import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, loadsScripts, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { Recovery, checksum, migrations, version } =
  await import("../src/migrations.ts");
const { AdminDO, default: worker } = await import(
  process.env.BLASTO_TEST_BUNDLE || "../src/index.ts"
);

test("migration digests use SHA-256 and versions are contiguous", async () => {
  assert.equal(
    await checksum("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  migrations.forEach((m, i) => assert.equal(m.version, i + 1));
});

function memory() {
  let map = new Map();
  const kv = {
    get: (k) => structuredClone(map.get(k)),
    put: (k, v) => map.set(k, structuredClone(v)),
    delete: (k) => map.delete(k),
    list: ({ prefix }) => Array.from(map).filter(([k]) => k.startsWith(prefix)),
  };
  return {
    kv,
    transactionSync(fn) {
      const before = structuredClone(map);
      try {
        return fn();
      } catch (e) {
        map = before;
        throw e;
      }
    },
  };
}
test("failed SQL bootstrap enters persistent safe mode even without SQL", async () => {
  const storage = memory();
  storage.sql = {
    exec() {
      throw Error();
    },
  };
  const engine = new Recovery(storage);
  await engine.boot();
  assert.equal(engine.health().safe_mode, true);
  assert.equal(new Recovery(storage).safe, true);
});

// Node 20 lacks node:sqlite. Exercise the real SQLite dialect on Node 22.13+.
const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));
function database() {
  const db = new DatabaseSync(":memory:");
  const state = memory();
  return {
    kv: state.kv,
    sql: {
      exec(query, ...args) {
        const rows = db.prepare(query).all(...args);
        return { toArray: () => rows };
      },
    },
    transactionSync(fn) {
      db.exec("BEGIN");
      try {
        const result = state.transactionSync(fn);
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
const run = "POST /api/migrations/run",
  snap = "POST /api/recovery/snapshots",
  rollback = "POST /api/recovery/rollback",
  status = "GET /api/migrations/status";
if (DatabaseSync) {
  test("first request preview leaves schema pending and large Unicode snapshots round-trip", async () => {
    const storage = database(),
      engine = new Recovery(storage);
    await engine.boot(true);
    await engine.route(run, { dry_run: true });
    assert.equal(engine.health().schema_version, 0);
    const label = "🟢".repeat(700000);
    storage.kv.put("audit:1", { label });
    await engine.boot();
    storage.kv.delete("audit:1");
    await engine.route(rollback, {});
    assert.ok(storage.kv.get("audit:1").label === label);
  });
  test("restart finishes interrupted automatic recovery once and preserves unverified data", async () => {
    const storage = database();
    await new Recovery(storage).boot();
    storage.kv.put("tenant:later", { name: "later" });
    storage.kv.put("recovery:safe", "crash_loop");
    storage.kv.put("recovery:pending", {
      reason: "crash_loop",
      component: "admin",
    });
    const engine = new Recovery(storage);
    await engine.boot();
    await new Recovery(storage).boot();
    assert.equal(storage.kv.get("tenant:later"), undefined);
    assert.equal(storage.kv.get("recovery:pending"), undefined);
    const { snapshots } = await engine.route("GET /api/recovery/snapshots", {});
    assert.equal(snapshots.length, 2);
    assert.equal(snapshots[0].is_last_known_good, 0);
    await engine.route(rollback, { snapshot_id: snapshots[0].id });
    assert.equal(storage.kv.get("tenant:later").name, "later");
  });
  test("snapshot storage failure preserves current state and blocks upgrades", async () => {
    const storage = database();
    await new Recovery(storage).boot();
    storage.kv.put("tenant:new", { name: "current" });
    storage.sql.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON system_snapshots BEGIN SELECT raise(ABORT,'fault'); END",
    );
    const engine = new Recovery(storage, [
      ...migrations,
      { version: 5, name: "next", sql: "CREATE TABLE example(id INTEGER)" },
    ]);
    await engine.boot();
    assert.equal(engine.health().recovery_status, "snapshot_failed");
    assert.equal(engine.health().schema_version, 4);
    assert.equal(storage.kv.get("tenant:new").name, "current");
  });

  test("dry runs validate SQL without persisting DDL, history or snapshots; lease fences concurrent runs", async () => {
    const storage = database(),
      steps = [],
      engine = new Recovery(storage, steps);
    await engine.boot();
    steps.push(...migrations);
    const first = engine.route(run, { dry_run: true });
    await assert.rejects(engine.route(run, {}), { status: 423 });
    assert.deepEqual((await first).pending, [1, 2, 3, 4]);
    const query = (sql) => storage.sql.exec(sql).toArray();
    assert.equal(
      query("SELECT * FROM sqlite_master WHERE name='snapshot_history'").length,
      0,
    );
    assert.equal(query("SELECT * FROM system_snapshots").length, 0);
    assert.equal(engine.health().schema_version, 0);
    query("INSERT INTO migration_locks VALUES('schema','stale',1,2)");
    await engine.route(run, {});
    await new Recovery(storage).boot();
    assert.equal(query("SELECT * FROM system_snapshots").length, 1);
    assert.equal(query("SELECT * FROM migration_locks").length, 0);
    assert.equal((await engine.route(status, {})).migrations.length, 4);
    query("UPDATE schema_migrations SET checksum='changed' WHERE version=1");
    await assert.rejects(engine.route(run, { dry_run: true }), /checksum/);
    assert.equal(engine.safe, false);
    const restart = new Recovery(storage);
    await restart.boot();
    assert.equal(restart.safe, true);
    await assert.rejects(restart.route(run, {}), /checksum/);
  });
  test("invalid step rolls back the batch and restores pre-migration state", async () => {
    const storage = database(),
      steps = [
        ...migrations,
        { version: 5, name: "broken", sql: "INVALID SQL" },
      ];
    storage.kv.put("tenant:a", { name: "A" });
    const engine = new Recovery(storage, steps);
    await engine.boot();
    assert.equal(engine.health().schema_version, 0);
    assert.equal(engine.safe, true);
    assert.equal(storage.kv.get("tenant:a").name, "A");
    assert.ok(
      (await engine.route(status, {})).events.some(
        (e) => e.kind === "rollback",
      ),
    );
    await assert.rejects(
      engine.route(run, { dry_run: true }),
      /Migration failed/,
    );
    steps.pop();
    await engine.route(run, {});
    assert.equal(engine.safe, false);
  });
  test("snapshot scope, integrity, explicit and default rollback, rollback transaction failure", async () => {
    const storage = database(),
      engine = new Recovery(storage),
      kv = storage.kv;
    await engine.boot();
    const included = ["tenant:a", "license:a", "invoice:a", "code:a", "billing", "audit:a"],
      excluded = ["owner", "secret", "session:a", "outbox:a"];
    for (const k of [...included, ...excluded]) kv.put(k, { deals: [1] });
    const { snapshot_id } = await engine.route(snap, { label: "Baseline" });
    for (const k of [...included, ...excluded]) kv.put(k, { deals: [2] });
    kv.put("license:new", {});
    await engine.route(snap, {});
    const listing = await engine.route("GET /api/recovery/snapshots", {});
    assert.ok(!JSON.stringify(listing).includes("state_json"));
    await assert.rejects(engine.route(rollback, { snapshot_id: "missing" }), {
      status: 404,
    });
    const put = kv.put;
    kv.put = () => {
      throw Error("fault");
    };
    await assert.rejects(engine.route(rollback, { snapshot_id }), /fault/);
    kv.put = put;
    assert.deepEqual(kv.get("license:new"), {});
    await engine.route(rollback, { snapshot_id });
    assert.equal(kv.get("license:new"), undefined);
    for (const k of included) assert.deepEqual(kv.get(k).deals, [1]);
    for (const k of excluded) assert.deepEqual(kv.get(k).deals, [2]);
    kv.delete("billing");
    await engine.route(rollback, {});
    assert.deepEqual(kv.get("billing").deals, [1]);
    storage.sql.exec("UPDATE system_snapshots SET state_json='[]'");
    await assert.rejects(engine.route(rollback, {}), /checksum/);
    assert.deepEqual(kv.get("billing").deals, [1]);
  });
  test("pricing v2 migrates stored billing once and rollback restores the v1 record", async () => {
    const storage = database(),
      kv = storage.kv,
      v1 = {
        policy: { default_trial_days: 21, overage_policy: { per_seat_cents: 500, per_worker_cents: 321 } },
        products: [
          ["vibe", 2900], ["bots", 3900], ["pulse", 1900],
        ].map(([id, monthly_cents]) => ({ id, name: id, monthly_cents, annual_discount_pct: null, description: "" })),
        bundles: [{ id: "builder", name: "Builder Bundle", products: ["pulse", "vibe"], bundle_discount_pct: 10 }],
        deals: [{ id: "a", code: "A", type: "percent_off", value: 5 }],
      };
    await new Recovery(storage, migrations.slice(0, 2)).boot();
    kv.put("billing", v1);
    const engine = new Recovery(storage);
    await engine.boot(true);
    assert.deepEqual((await engine.route(run, { dry_run: true })).pending, [3, 4]);
    assert.deepEqual(kv.get("billing"), v1);
    await engine.boot();
    assert.equal(engine.health().schema_version, 4);
    assert.equal(engine.safe, false);
    const v2 = kv.get("billing");
    assert.equal(v2.pricing_version, 2);
    assert.equal(v2.bundles.length, 1);
    assert.equal(v2.bundles[0].monthly_cents, 3900);
    assert.equal(v2.policy.default_trial_days, 21);
    assert.equal(v2.policy.overage_policy.per_seat_cents, 1500);
    assert.equal(v2.policy.overage_policy.per_worker_cents, 321);
    assert.deepEqual(v2.deals, [{ ...v1.deals[0], allow_stacking: false }]);
    await new Recovery(storage).boot();
    assert.deepEqual(kv.get("billing"), v2);
    await engine.route(rollback, {});
    assert.deepEqual(kv.get("billing"), v1);
    assert.equal(engine.health().schema_version, 4);
  });
  test("pricing v2 leaves installations without stored billing on the defaults", async () => {
    const storage = database();
    await new Recovery(storage).boot();
    assert.equal(storage.kv.get("billing"), undefined);
  });
  function client() {
    const storage = database(),
      state = { storage, blockConcurrencyWhile: (fn) => fn() };
    let app = new AdminDO(state, {}),
      cookie = "";
    async function request(path, body) {
      const response = await app.fetch(
        new Request("https://admin.blasto.dev/api/" + path, {
          headers: { cookie, "Content-Type": "application/json" },
          body,
          method: body ? "POST" : "GET",
        }),
      );
      if (response.headers.has("set-cookie"))
        cookie = response.headers.get("set-cookie").split(";")[0];
      return response;
    }
    async function api(path, b, expected = 200) {
      const r = await request(path, JSON.stringify(b));
      assert.equal(r.status, expected, path);
      const data = await r.json();
      if (expected === 200 && !path.startsWith("auth/")) {
        assert.equal(data.api_version, "2026-12-22");
        assert.deepEqual(data.capabilities, version.capabilities);
      }
      return data;
    }
    return {
      api,
      storage,
      restart: () => (app = new AdminDO(state, {})),
      setup: () =>
        api("auth/setup", { username: "owner", password: crypto.randomUUID() }),
      fetch: (path, init) => request(path.slice(5), init.body),
    };
  }
  test("owner-only operations, crash window, component isolation, durable watchdog and resume", async () => {
    const { api, setup, storage, restart } = client();
    assert.equal((await api("health")).safe_mode, false);
    await api("migrations/status", undefined, 401);
    const denied = await api("recovery/crash-report", { locale: "es" }, 401);
    assert.equal(denied.api_version, version.api_version);
    assert.deepEqual(denied.capabilities, version.capabilities);
    assert.equal(denied.error, "Sign in required");
    assert.equal(denied.locale, "es");
    assert.equal(denied.message, "Inicie sesión");
    await setup();
    await api("migrations/run", { dry_run: 1 }, 400);
    await api("recovery/crash-report", { component: "other" }, 400);
    assert.deepEqual(
      (await api("updates/components")).components.map((c) => c.component),
      ["core", "admin", "bots", "vibe", "pulse"],
    );
    storage.kv.put("tenant:a", { name: "before" });
    const baseline = await api("recovery/snapshots", {});
    storage.kv.put("tenant:a", { name: "after" });
    const report = (component = "admin") =>
      api("recovery/crash-report", { component });
    await report();
    storage.sql.exec("UPDATE recovery_events SET created_at=1");
    await report("bots");
    await report();
    restart();
    assert.equal((await report()).safe_mode, false);
    const crash = await report();
    assert.equal(crash.safe_mode, true);
    assert.equal(crash.snapshot_id, baseline.snapshot_id);
    assert.equal(storage.kv.get("tenant:a").name, "before");
    restart();
    assert.equal((await api("health")).safe_mode, true);
    await api("licenses/redeem", {}, 503);
    await api("admin/tenants", {}, 503);
    await api("recovery/snapshots", {}, 409);
    await api("migrations/run", { dry_run: true });
    assert.equal((await api("health")).safe_mode, true);
    await api("migrations/run", {});
    assert.equal((await report()).crashes, 1);
    assert.equal((await api("health")).safe_mode, false);
  });
  test("Updates & Recovery renders, creates and restores through the dashboard", async () => {
    const { fetch, setup, storage } = client();
    await setup();
    const html = await (
      await worker.fetch(new Request("https://admin.blasto.dev/"), {})
    ).text();
    const root = {},
      document = { documentElement: {}, querySelector: (s) => (s === "#root" ? root : {}) };
    await runInNewContext(pageScript(html), loadsScripts({
    BlastoUI: blastoUi(),
      document,
      navigator: {},
      fetch,
      confirm: () => true,
      setTimeout: () => 0,
      clearTimeout: () => {},
    }));
    const click = (act) =>
      document.onclick({ target: { closest: () => ({ dataset: { act } }) } });
    await click("tab:5");
    assert.match(root.innerHTML, /Healthy/);
    assert.doesNotMatch(root.innerHTML, /Watchdog|Component updates|Migration history/);
    await fetch("/api/recovery/crash-report", {
      method: "POST",
      body: JSON.stringify({ component: "admin" }),
    });
    await click("tab:5");
    assert.match(root.innerHTML, /Degraded/);
    assert.match(root.innerHTML, /Component updates/);
    await click("snapshot");
    assert.match(root.innerHTML, /data-act="rollback:/);
    await document.onchange({ target: { id: "language", value: "es" } });
    assert.match(root.innerHTML, /Degradado/);
    storage.kv.put("tenant:later", {});
    await click(root.innerHTML.match(/data-act="(rollback:[^"]+)"/)[1]);
    assert.equal(storage.kv.get("tenant:later"), undefined);
  });
}
