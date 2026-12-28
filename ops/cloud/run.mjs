// Usage and release precautions in ../../docs/CLOUD.md. The default operation
// reads one job from Admin and prints a redacted preview. Never run in CI.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { directory } from "./directory.mjs";
import { Journal, workspaceId } from "./state.mjs";
import { Cloudflare, settings } from "./provider.mjs";
import { Database, connect } from "./database.mjs";
import { deployment, packages, installer, verify, wrangler } from "./deployment.mjs";
import { preview, provision } from "./provision.mjs";

const { values } = parseArgs({ options: { id: { type: "string" }, config: { type: "string" }, to: { type: "string" },
  apply: { type: "boolean" }, rollback: { type: "boolean" } } });
let phase = "arguments";
const status = name => { phase = name; console.log(name); };

async function run() {
  if (process.env.CI) throw Error("production operator only");
  const env = process.env, id = workspaceId(values.id);
  const api = directory(env.BLASTO_CLOUD_OPERATOR_SECRET);
  phase = "read-directory";
  const job = await api.job(id);
  console.log(JSON.stringify(preview(job, values.to, values.rollback)));
  if (!values.apply) return console.log("Preview only. No provider changes.");
  phase = "configuration";
  const config = settings(JSON.parse(readFileSync(values.config, "utf8")));
  if (!config.publicKey) throw Error("production operator only");
  const schema = readFileSync(config.schema, "utf8");
  const stack = installer(config.installer);
  const packs = packages(config, job);
  const databases = new Map();
  const store = new Journal(config.state, id, env.BLASTO_CLOUD_STATE_KEY, job.stage === "queued");
  try {
    const token = env.CLOUDFLARE_API_TOKEN;
    const provider = new Cloudflare(config, token, store);
    const context = JSON.stringify([job.id, job.host, job.price.products, config.account, config.zone, config.publicKey]);
    if (store.state.context && store.state.context !== context) throw Error("workspace changed");
    if (!store.state.context) store.update({ context });
    const database = async key => {
      if (databases.has(key)) return databases.get(key);
      const cluster = config.clusters[key];
      const user = env[cluster.userEnv], password = env[cluster.passwordEnv];
      if (!user || !password) throw Error("missing operator database credential");
      const connection = await connect(cluster, { user, password });
      const db = new Database({ job, cluster: key, connection, schema });
      databases.set(key, db);
      return db;
    };
    const result = await provision({
      id, directory: api, store, provider, database, status,
      plan: (current, cluster, drive) => deployment({ job: current, cluster, drive, store, config, stack, packs }),
      upload: spec => wrangler(config.wrangler, spec, token, false),
      check: (current, fresh) => verify({ job: current, fresh, store, stack }),
    }, values.to, values.rollback);
    console.log(JSON.stringify(result));
  } finally {
    await Promise.allSettled([...databases.values()].map(db => db.db.end()));
    store.close();
  }
}

run().catch(() => {
  // Drivers can include SQL or server responses in errors. Print the safe step only.
  console.error("Cloud operation stopped during " + phase + ". Check the private runbook and resume using the original state.");
  process.exitCode = 1;
});
