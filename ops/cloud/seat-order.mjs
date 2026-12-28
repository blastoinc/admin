// Private CLI. Redirect a preview to an owner-only file, check it with the
// customer, then supply that same quote to --apply --approved <path>.
import { parseArgs } from "node:util";
import { lstatSync, readFileSync } from "node:fs";
import { Journal, workspaceId } from "./state.mjs";
import { directory } from "./directory.mjs";
import { settings } from "./provider.mjs";
import { Database, connect } from "./database.mjs";
import { installer } from "./deployment.mjs";
import { Payments } from "./stripe.mjs";
import { activeUsers, estimate, resize } from "./seats.mjs";

async function main() {
  const { values } = parseArgs({ options: { id: { type: "string" }, config: { type: "string" },
    seats: { type: "string" }, approved: { type: "string" }, apply: { type: "boolean" } } });
  if (process.env.CI || (values.apply ? (!values.approved || values.seats) :
      (values.approved || !/^[1-9][0-9]*$/.test(values.seats)))) throw Error("invalid arguments");
  const id = workspaceId(values.id);
  let approved;
  if (values.apply) {
    const file = lstatSync(values.approved);
    if (!file.isFile() || file.size > 8192 || file.uid !== process.getuid() || file.mode & 0o077)
      throw Error("unsafe approval file");
    approved = JSON.parse(readFileSync(values.approved, "utf8"));
  }
  const config = settings(JSON.parse(readFileSync(values.config, "utf8")));
  const api = directory(process.env.BLASTO_CLOUD_OPERATOR_SECRET);
  const payments = new Payments(process.env.STRIPE_CLOUD_OPERATOR_KEY);
  const stack = installer(config.installer);
  const store = new Journal(config.state, id, process.env.BLASTO_CLOUD_STATE_KEY, false);
  let connection;
  try {
    const job = await api.job(id);
    if (store.state.move || store.state.context !== JSON.stringify([
      job.id, job.host, job.price.products, config.account, config.zone, config.publicKey,
    ])) throw Error("placement changed");
    const context = { job, directory: api, payments, count: () => activeUsers(job, store, stack),
      ceiling: async seats => {
        if (!values.apply) throw Error("preview only");
        const c = config.clusters[job.cluster];
        const user = process.env[c.userEnv], password = process.env[c.passwordEnv];
        if (!user || !password) throw Error("missing operator database credential");
        connection ??= await connect(c, { user, password });
        const db = new Database({ job, cluster: job.cluster, connection, schema: readFileSync(config.schema, "utf8") });
        await db.ceiling(seats);
      } };
    const result = values.apply ? await resize(context, approved) : await estimate(context, Number(values.seats));
    console.log(JSON.stringify(result, null, 2));
    if (result.outcome === "cancel") process.exitCode = 2;
  } finally {
    store.close();
    await connection?.end();
  }
}

main().catch(() => {
  console.error("Seat order stopped. Reconcile the current subscription and original quote before retrying.");
  process.exitCode = 1;
});
