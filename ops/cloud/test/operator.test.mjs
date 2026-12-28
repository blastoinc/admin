import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Cloudflare, settings } from "../provider.mjs";
import { verifyJob, workerName, publicName } from "../directory.mjs";
import { Journal } from "../state.mjs";
import { preview, provision } from "../provision.mjs";
import { sample, config, journal, http, hex } from "./fixture.mjs";

test("only exact directory-owned hosts and immutable resources can reach a provider", () => {
  const w = sample();
  const summary = JSON.stringify(preview(w));
  for (const value of [w.license_key, w.email, w.name, w.db_user]) assert.ok(!summary.includes(value));
  for (const bad of [{ id: "other" }, { host: "example.com" }, { database: "bcother" }, { db_user: "root" },
    { bucket: sample().bucket }, { stage: "reserved" }, { cluster: "../" }, { destination: "a" },
    { slug: "other" }, { origins: { ...w.origins, core: "https://alpha.core.blasto.dev.example.com" } },
    { origins: { ...w.origins, bots: "https://beta.bots.blasto.dev" } }, { origins: { ...w.origins, extra: "https://example.org" } }])
    assert.throws(() => verifyJob({ ...w, ...bad }, w.id));
  assert.throws(() => preview(w, "b"));
  assert.throws(() => preview({ ...w, stage: "active" }, "a"));
  assert.throws(() => preview(w, undefined, true));
  const c = config();
  assert.throws(() => settings({ ...c, clusters: { a: c.clusters.a, b: c.clusters.a } }));
});

test("one encrypted, restartable journal per workspace, with exclusive access and an authenticated identity", t => {
  const w = sample(), { store, key, dir } = journal(t, w);
  const value = store.secret("coreToken");
  store.secret("bootstrap");
  store.update({ owner: w.email });
  const ciphertext = readFileSync(store.file);
  assert.ok(!ciphertext.includes(value) && !ciphertext.includes(w.email));
  assert.equal(statSync(store.file).mode & 0o777, 0o600);
  assert.throws(() => new Journal(dir, w.id, key, true), /EEXIST/);
  store.close();
  assert.throws(() => new Journal(dir, w.id, hex(32)));
  const other = randomUUID();
  assert.throws(() => new Journal(dir, other, key, false), /existing workspace/);
  copyFileSync(store.file, join(dir, other + ".gcm"));
  assert.throws(() => new Journal(dir, other, key));
  const next = new Journal(dir, w.id, key);
  assert.equal(next.secret("coreToken"), value);
  next.forget("bootstrap"); next.close();
  const last = new Journal(dir, w.id, key);
  assert.equal(last.secrets.bootstrap, undefined);
  last.close();
  ciphertext[30] ^= 1;
  writeFileSync(store.file, ciphertext);
  assert.throws(() => new Journal(dir, w.id, key));
});

function setup(t) {
  const w = sample(), c = config(), { store } = journal(t, w);
  const mock = http(c);
  const provider = new Cloudflare(c, "fixture-only", store, mock.fetcher);
  const reports = [], checks = [], servers = {}, events = [];
  const db = key => servers[key] ??= {
    servingFlag: 0,
    async setup() { assert.equal(this.servingFlag, 0); this.db = w.database; },
    async open() { assert.equal(this.db, w.database); return { serving: this.servingFlag }; },
    async serving(value) {
      this.servingFlag = Number(value);
      if (Object.values(servers).filter(s => s.servingFlag).length > 1) throw Error("split brain");
    },
    async copyTo(dest) {
      assert.ok(!this.servingFlag && !dest.servingFlag);
      assert.ok(mock.routes.every(r => r.script === workerName(w, "maintenance")));
      dest.copied = (dest.copied ?? 0) + 1;
      return { sample: { count: 2, sha256: "fixture" } };
    },
  };
  const args = {
    id: w.id, store, provider, database: db, status: s => events.push(s),
    directory: {
      job: async () => structuredClone(w),
      async report(current, stage, extra) {
        assert.equal(current.revision, w.revision);
        if (stage === "moving") w.destination = extra.destination;
        if (stage === "active") {
          assert.equal(extra.verified, true);
          if (w.stage === "moving") {
            assert.equal(extra.destination, w.destination);
            if (!extra.rollback) w.cluster = w.destination;
            w.destination = "";
          }
        }
        w.stage = stage; w.revision++; reports.push(stage);
        return structuredClone(w);
      },
    },
    plan: (job, cluster, drive) => [...w.price.products, "gateway"].map(app => ({ app,
      worker: { name: workerName(job, app), vars: { BLASTO_CLOUD_INSTALLATION: store.state.marker }, cluster, drive } })),
    upload: item => mock.create(item),
    async check(job, fresh) {
      if (fresh) store.secret("bootstrap");
      assert.equal(mock.routes.length, w.price.products.length);
      assert.ok(mock.routes.every(r => w.price.products.some(app =>
        r.pattern === new URL(w.origins[app]).host + "/*" && r.script === publicName(w, app))));
      const serving = Object.keys(servers).filter(key => servers[key].servingFlag);
      assert.equal(serving.length, 1);
      checks.push([fresh, serving[0]]);
    },
  };
  return { args, w, c, mock, provider, store, reports, servers, events, checks };
}

const responsePage = (result, result_info) => Response.json({ result, result_info, success: true });

test("check every Hyperdrive page before using a placement or creating a new configuration", async t => {
  const { c, provider, w, mock } = setup(t);
  const rows = Array.from({ length: 47 }, (_, i) => ({ id: hex(), name: "other-" + i }));
  const reads = [];
  provider.fetch = (url, init) => {
    const u = new URL(url);
    if (!u.pathname.endsWith("/hyperdrive/configs") || init.method !== "GET") return mock.fetcher(url, init);
    const page = Number(u.searchParams.get("page") || 1);
    reads.push(page);
    return responsePage(rows.slice((page - 1) * 20, page * 20), { page, per_page: 20, total_count: rows.length });
  };
  c.maxConfigs = 47;
  await assert.rejects(provider.ensureDrive(w, "a", hex()), /no capacity/);
  assert.deepEqual(reads, [1, 2, 3]);
  c.maxConfigs = 48;
  rows.at(-1).name = workerName(w, "a");
  await assert.rejects(provider.ensureDrive(w, "a", hex()), /duplicate/);
  assert.equal(mock.posts.length, 0);
  rows.at(-1).name = "unrelated";
  assert.equal(await provider.ensureDrive(w, "a", hex()), mock.drives[0].id);
  assert.equal(mock.drives.length, 1);
  assert.deepEqual(reads, [1, 2, 3, 1, 2, 3, 1, 2, 3]);
});

test("a route on the next cursor page blocks deployment and lookup preserves DNS filters", async t => {
  const { provider, w, mock } = setup(t);
  const cursor = "part+two/a?b=c&d";
  let dnsPages = 0;
  provider.fetch = (url, init) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/dns_records")) {
      assert.ok(u.searchParams.get("name").endsWith(".blasto.dev"));
      const page = Number(u.searchParams.get("page") || 1);
      dnsPages++;
      return responsePage([{ id: hex(), type: page === 1 ? "TXT" : "AAAA", proxied: page === 2 }], { page, total_pages: 2 });
    }
    if (!u.pathname.endsWith("/workers/routes")) return mock.fetcher(url, init);
    assert.equal(init.method, "GET");
    if (!u.searchParams.has("cursor"))
      return responsePage([{ id: hex(), pattern: "elsewhere.com/*" }], { cursor });
    assert.equal(u.searchParams.get("cursor"), cursor);
    return responsePage([{ id: hex(), pattern: w.host + "/*", script: "other" }], {});
  };
  await assert.rejects(provider.preflight(w), /conflicting route/);
  assert.equal(dnsPages, 2 * Object.keys(w.origins).length);
  assert.equal(mock.posts.length, 0);
});

test("do not provision from a repeated, truncated or changing inventory", async t => {
  const { provider, w, mock } = setup(t);
  const id = hex();
  for (const respond of [
    () => responsePage([{ id: hex() }], { cursors: { after: "repeated" } }),
    () => responsePage([{ id: hex() }], { page: 1, total_pages: 2 }),
    p => responsePage([{ id }], { page: p, per_page: 1, total_count: 2 }),
    p => responsePage([{ id: hex() }], { page: p, per_page: 1, total_count: p + 1 }),
    p => responsePage(p === 1 ? [{ id }] : [], { page: p, total_count: 2, total_pages: 2 }),
    () => responsePage([{ id }], { page: 1, total_pages: 1, total_count: 2 }),
  ]) {
    let reads = 0;
    provider.fetch = (url, init) => {
      if (!new URL(url).pathname.endsWith("/hyperdrive/configs") || init.method !== "GET") return mock.fetcher(url, init);
      assert.ok(++reads <= 2);
      return respond(reads);
    };
    await assert.rejects(provider.ensureDrive(w, "a", hex()), /incomplete provider/);
    assert.equal(mock.posts.length, 0);
  }
});

test("Cloudflare rejects public or foreign storage, unverified private networking and conflicting routes", async t => {
  const { provider, w, mock, c } = setup(t);
  await provider.preflight(w);
  mock.dns = false;
  await assert.rejects(provider.preflight(w), /proxied DNS/);
  mock.dns = true;
  mock.hosts = ["*.blasto.dev"];
  await assert.rejects(provider.preflight(w), /certificate/);
  mock.hosts = Object.values(w.origins).map(o => new URL(o).hostname);
  mock.routes.push({ id: hex(), pattern: w.host + "/other/*", script: "other" });
  await assert.rejects(provider.preflight(w), /conflicting route/);
  mock.routes.length = 0;
  const name = workerName(w, "gateway");
  mock.scripts[name] = { bindings: [] };
  await assert.rejects(provider.preflight(w), /unrecognized Worker/);
  mock.tls = "disabled";
  await assert.rejects(provider.ensureDrive(w, "a", hex()), /TLS/);
  assert.equal(mock.posts.length, 0);
  mock.tls = "verify_full";
  const drive = await provider.ensureDrive(w, "a", hex());
  assert.equal(mock.drives[0].origin.service_id, c.clusters.a.serviceId);
  assert.equal(mock.drives[0].origin.user, w.db_user);
  assert.equal(mock.drives[0].id, drive);
  mock.drives[0].caching.disabled = false;
  await assert.rejects(provider.ensureDrive(w, "a", hex()), /mismatch/);
  mock.buckets[w.bucket] = { name: w.bucket, creation_date: "earlier" };
  await assert.rejects(provider.bucket(w), /unrecognized bucket/);
  delete mock.buckets[w.bucket];
  await provider.bucket(w);
  mock.custom = [{ domain: "other" }];
  await assert.rejects(provider.bucket(w), /private/);
  mock.custom = []; mock.publicAccess = true;
  await assert.rejects(provider.bucket(w), /private/);
  delete mock.buckets[w.bucket];
  await assert.rejects(provider.bucket(w), /missing workspace bucket/);
});

test("verify after publication, resume a failed setup, then move with no bucket or hostname change", async t => {
  const { args, store, checks, w, reports, mock, servers } = setup(t);
  const check = args.check;
  args.check = async (...params) => { await check(...params); throw Error("SSO pending"); };
  await assert.rejects(provision(args), /SSO pending/);
  assert.deepEqual(reports, ["database", "storage", "deployed"]);
  assert.ok(store.secrets.bootstrap);
  args.check = check;
  const first = await provision(args);
  assert.equal(first.stage, "active");
  assert.equal(store.secrets.bootstrap, undefined);
  assert.equal(mock.drives.length, 1);
  const active = await provision(args);
  assert.deepEqual(active, first);
  assert.deepEqual(reports, ["database", "storage", "deployed", "active"]);
  const next = await provision(args, "b");
  assert.equal(next.cluster, "b");
  assert.equal(next.host, first.host);
  assert.equal(next.bucket, first.bucket);
  assert.equal(mock.drives.length, 2);
  assert.equal(Object.keys(mock.buckets).length, 1);
  assert.equal(servers.a.servingFlag, 0);
  assert.equal(servers.b.copied, 1);
  assert.deepEqual(checks.at(-1), [false, "b"]);
  assert.deepEqual(reports.slice(-2), ["moving", "active"]);
  assert.equal(w.destination, "");
  await assert.rejects(provision(args, "a"), /clean placement/);
});

test("a pre-cutover interruption permits a verified rollback", async t => {
  const { args, w, servers, store } = setup(t);
  await provision(args);
  servers.a.copyTo = async () => { throw Error("verification failed"); };
  await assert.rejects(provision(args, "b"), /verification failed/);
  assert.equal(w.stage, "moving");
  assert.equal(servers.a.servingFlag, 0);
  assert.equal(store.state.move.committed, undefined);
  await provision(args, undefined, true);
  assert.equal(w.stage, "active");
  assert.equal(w.cluster, "a");
  assert.equal(servers.b.servingFlag, 0);
  assert.equal(servers.a.servingFlag, 1);
});

test("after the destination could have accepted a write, only a forward retry is safe", async t => {
  const { args, w, servers, store } = setup(t);
  await provision(args);
  const check = args.check;
  args.check = async () => { throw Error("interrupted"); };
  await assert.rejects(provision(args, "b"), /interrupted/);
  assert.equal(w.stage, "moving");
  assert.ok(store.state.move.committed);
  assert.equal(servers.b.servingFlag, 1);
  await assert.rejects(provision(args, undefined, true), /unsafe change/);
  args.check = check;
  await provision(args);
  assert.equal(w.cluster, "b");
  assert.equal(servers.a.servingFlag, 0);
  assert.equal(servers.b.copied, 1);
});
