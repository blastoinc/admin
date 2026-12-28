// Local release acceptance. See docs/CLOUD.md. Only the loopback MySQL ports are
// configurable. No production entry point, URLs, operator state, keys or tokens.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createConnection } from "mysql2/promise";
import { config, hex, http, journal } from "./fixture.mjs";
import { local, trial } from "./site.mjs";
import { checkBilling } from "./paid-workspace.mjs";
import { Database } from "../database.mjs";
import { deployment, installer, packages, packageHash, verify } from "../deployment.mjs";
import { Cloudflare } from "../provider.mjs";
import { provision } from "../provision.mjs";
import { activeUsers } from "../seats.mjs";

const sibling = path => fileURLToPath(new URL("../../../../" + path, import.meta.url));
const types = { wasm: "CompiledWasm", svg: "Text" };

function modules(worker) {
  const files = readdirSync(worker.base_dir).filter(path => /\.(?:wasm|svg)$/.test(path));
  return [basename(worker.main), ...files].map(path => ({
    path, type: types[path.split(".").at(-1)] ?? "ESModule", contents: readFileSync(join(worker.base_dir, path)),
  }));
}

test("a Complete trial opens five apps, converts, changes seats and moves without losing access", { timeout: 240000 }, async t => {
  const { LOCAL_CLOUD_MYSQL, LOCAL_CLOUD_MYSQL_PASSWORD, LOCAL_CLOUD_PACKAGES } = process.env;
  const ports = LOCAL_CLOUD_MYSQL?.split(",").map(Number);
  assert.ok(ports?.length === 2 && ports[0] !== ports[1] &&
    ports.every(port => Number.isSafeInteger(port) && port > 0 && port <= 65535) &&
    LOCAL_CLOUD_MYSQL_PASSWORD && LOCAL_CLOUD_PACKAGES, "Set the three local fixture variables from docs/CLOUD.md");
  const { Miniflare, Response: WorkerResponse, convertV4MiniflareOptions } =
    createRequire(sibling("vibe/package.json"))("miniflare");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const cfg = config();
  cfg.publicKey = publicKey.export({ type: "spki", format: "der" }).toString("base64url");
  const site = local(t, {
    LICENSE_ED25519_PUBLIC_KEY: cfg.publicKey,
    LICENSE_ED25519_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url"),
  });
  const { call, job, operator, sent, admin, issueInvite } = site;
  const invite = await issueInvite(2);
  const { id, receipt } = await call("signup/trial", { ...trial, selection: "complete", total_cents: 36300 }, 201);
  const status = () => call("signup/cloud-status", { id, receipt });
  const initial = await job(id);
  assert.equal(initial.host, "acme.core.blasto.dev");
  assert.equal(initial.cluster, "a");
  assert.equal((await status()).ready, false);
  assert.deepEqual([...initial.price.products].sort(), ["bots", "command-center", "core", "pulse", "vibe"]);
  const second = await call("signup/trial", { ...trial, slug: "beta", email: "beta@example.org" }, 201);
  const peer = await job(second.id);
  assert.deepEqual(invite().redemptions.map(r => r.tenant_id), [id, second.id]);
  assert.equal(peer.cluster, "b"); // placement a has reached the local fixture's budget
  assert.notEqual(peer.bucket, initial.bucket);
  assert.notEqual(peer.database, initial.database);
  await call("signup/cloud-status", { id: second.id, receipt }, 404);
  const { dir, store } = journal(t, initial);
  const directory = {
    job,
    async seats(id, body) { return (await operator("seats", { id, ...body })).seats; },
    async report(current, stage, detail) {
      await operator("report", { id, revision: current.revision, stage, ...detail });
      if (stage === "moving") assert.equal((await status()).ready, false);
      return job(id);
    },
  };

  cfg.packages = resolve(LOCAL_CLOUD_PACKAGES);
  cfg.digests = Object.fromEntries([...initial.price.products, "gateway"].map(app =>
    [app, packageHash(join(cfg.packages, app))]));
  const packs = packages(cfg, initial);
  const stack = installer(sibling("stack-installer"));
  const fixture = http(cfg), provider = new Cloudflare(cfg, hex(), store, fixture.fetcher);
  const schema = readFileSync(sibling("core/migrations/managed/001_core.sql"), "utf8");
  const databases = {};
  const address = cluster => ({ host: "127.0.0.1", port: ports[cluster === "a" ? 0 : 1],
    ssl: { rejectUnauthorized: false } }); // isolated containers use disposable self-signed certificates
  const database = async cluster => {
    if (!databases[cluster]) {
      const connection = await createConnection({ ...address(cluster), user: "root",
        password: LOCAL_CLOUD_MYSQL_PASSWORD, supportBigNumbers: true, bigNumberStrings: true, dateStrings: true });
      databases[cluster] = new Database({ job: initial, cluster, connection, schema });
    }
    return databases[cluster];
  };

  let runtime, specs, cluster;
  const dispatch = (url, init) => {
    assert.ok(Object.values(initial.origins).includes(new URL(url).origin), "only fixture origins");
    return runtime.dispatchFetch(url, { ...init, signal: undefined, redirect: "manual" });
  };
  const outboundService = async request => {
    const url = new URL(request.url);
    const options = { method: request.method, headers: request.headers,
      body: request.body ? await request.arrayBuffer() : undefined };
    if (url.href !== "https://admin.blasto.dev/api/v1/licenses/checkin") return dispatch(url, options);
    const response = await admin.fetch(new Request(url, options));
    return WorkerResponse.json(await response.json(), { status: response.status });
  };

  async function openWorkers(current) {
    const db = databases[cluster], password = store.secrets["mysql-" + cluster];
    // Miniflare's last hop is plaintext inside this machine. This account and
    // database exist only for this test. The isolated grant suite keeps TLS on.
    await db.run("ALTER USER " + db.account + " REQUIRE NONE");
    const client = await createConnection({ ...address(cluster), user: current.db_user, password });
    await client.end();
    const connection = "mysql://" + current.db_user + ":" + password + "@127.0.0.1:" +
      address(cluster).port + "/" + current.database;
    const workers = specs.map(({ app, worker, secrets }) => {
      const options = {
        name: app, bindings: { ...worker.vars, ...secrets }, modules: modules(worker),
        compatibilityDate: worker.compatibility_date, compatibilityFlags: worker.compatibility_flags, outboundService,
      };
      if (app === "gateway") {
        options.bindings.CORE_SAFETY_LAYER2_BACKEND = "heuristic-local";
        return { ...options, routes: [current.origins.core + "/*"], serviceBindings: { CORE_SERVICE: "core" } };
      }
      assert.equal(worker.hyperdrive[0].id, store.state.drives[cluster]);
      return { ...options, hyperdrives: { HYPERDRIVE: connection },
        r2Buckets: { R2_BUCKET: worker.r2_buckets[0].bucket_name },
        durableObjects: Object.fromEntries(worker.durable_objects.bindings.map(b =>
          [b.name, { className: b.class_name, useSQLite: true }])),
        ...(app === "core" ? {} : { routes: [current.origins[app] + "/*"], serviceBindings: { CORE: "gateway" } }),
      };
    });
    // A second tenant owns the same object key in the same emulated R2 account.
    workers.push({ name: "peer", script: "export default {}", modules: true, compatibilityDate: "2026-01-01",
      r2Buckets: { R2_BUCKET: peer.bucket }, outboundService });
    const root = join(dir, cluster);
    mkdirSync(root);
    // Preserve only the object store. All Durable Objects must cold-start.
    if (cluster === "b") renameSync(join(dir, "a/r2"), join(root, "r2"));
    runtime = new Miniflare(convertV4MiniflareOptions({ workers, resourcePersistencePath: root, cf: false }));
  }

  const ctx = {
    id, directory, store, provider, database,
    plan(current, target, drive) {
      cluster = target;
      specs = deployment({ job: current, cluster, drive, store, config: cfg, stack, packs });
      return specs;
    },
    async upload(spec) {
      fixture.create(spec);
      if (spec.app === "maintenance") {
        await runtime.dispose();
        runtime = undefined;
      }
    },
    async check(current, fresh) {
      await openWorkers(current);
      await verify({ job: current, fresh, store, stack, fetcher: dispatch });
    },
  };
  const bucket = async app => (await runtime.getBindings(app)).R2_BUCKET;
  const credentials = { email: initial.email, password: store.secret("bootstrap") };
  async function signIn() {
    const urls = initial.origins, apps = initial.price.products.filter(app => app !== "core");
    const owners = new stack.Owners({ store, fetch: dispatch, sleep: async () => {} });
    const cookie = await owners.signInCore(urls, credentials, Error("owner sign-in"));
    for (const app of apps) {
      if (app === "command-center") {
        const session = await owners.enter(app, urls, cookie);
        const home = await owners.request(urls[app], "/api/home", { cookie: session });
        assert.equal(home.status, 200);
        assert.ok(home.data.me);
      } else {
        await owners.checkApp("cloudflare", app, urls, credentials, apps, { coreCookie: cookie, setup: false, attempts: 1 });
      }
    }
    const response = await owners.request(urls.core, "/auth/logout", { cookie, body: {} });
    assert.ok(response.status >= 200 && response.status < 300);
  }
  try {
    await provision(ctx);
    assert.equal(store.secrets.bootstrap, undefined);
    assert.equal((await status()).ready, true);
    await signIn();
    const count = current => activeUsers(current, store, {
      Owners: class extends stack.Owners { constructor(input) { super({ ...input, fetch: dispatch }); } },
    });
    assert.equal(await count(initial), 1);
    await checkBilling({ id, site, directory, status, count, database: databases.a });
    assert.equal(invite().uses_count, 2);
    const before = sent.length;
    const key = "core/demo.bin";
    await (await bucket("core")).put(key, "retain me");
    assert.equal(await (await bucket("peer")).get(key), null);
    await (await bucket("peer")).put(key, "other workspace");
    await provision(ctx, "b");
    assert.equal(Number((await databases.a.open()).serving), 0);
    assert.equal(Number((await databases.b.open()).serving), 1);
    assert.equal(fixture.drives.length, 2);
    assert.deepEqual(Object.keys(fixture.buckets), [initial.bucket]);
    const content = async app => (await (await bucket(app)).get(key)).text();
    assert.equal(await content("bots"), "retain me");
    assert.equal(await content("peer"), "other workspace");
    const copied = await databases.b.inventory();
    for (const table of ["blasto_core_rows", "cc_tenant", "vibe_documents", "bots_kv", "pulse_kv"])
      assert.ok(copied.includes(table), table);
    assert.equal(sent.length, before);
    const moved = await job(id);
    assert.equal(moved.cluster, "b");
    assert.equal(moved.price.interval, "monthly");
    assert.equal(moved.price.seats, 5);
    assert.equal(Number((await databases.b.open()).seat_limit), 5);
    assert.equal(await count(moved), 1);
    for (const key of ["id", "host", "license_key", "database", "bucket"]) assert.ok(initial[key] === moved[key], key);
    assert.equal((await status()).ready, true);
    await signIn();
  } finally {
    await runtime?.dispose();
    await Promise.all(Object.values(databases).map(db => db.db.end()));
    store.close();
  }
});
