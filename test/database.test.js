import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { openSync, closeSync, writeFileSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import ts from "typescript";
register("../scripts/loader.mjs", import.meta.url);
const { default: worker, AdminDO } = await import("../src/index.ts");
const { AdminDO: HyperdriveDO } = await import("../src/hyperdrive.ts");
const { catalogs } = await import("../src/i18n.ts");
const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));
const user = { username: "owner", password: "test password" };
const mysqlUrl = process.env.MYSQL_TEST_URL;

function fakeD1() {
  const db = new DatabaseSync(":memory:");
  const statement = (sql, args = []) => ({
    bind: (...values) => statement(sql, values),
    exec: () => db.prepare(sql).all(...args),
    first: async (column) => db.prepare(sql).all(...args)[0]?.[column] ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
  });
  return {
    db,
    prepare: (sql) => statement(sql),
    async batch(statements) {
      db.exec("BEGIN");
      try {
        const results = statements.map((item) => ({ results: item.exec() }));
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw Error("D1_ERROR: " + error.message);
      }
    },
  };
}
async function mysqlBinding() {
  const { createConnection } = await import("mysql2/promise");
  const url = new URL(mysqlUrl);
  const binding = {
    host: url.hostname, port: Number(url.port || 3306), user: url.username,
    password: decodeURIComponent(url.password), database: url.pathname.slice(1),
  };
  const client = await createConnection(binding);
  await client.query("DROP TABLE IF EXISTS blasto_admin_records");
  await client.query("DROP TABLE IF EXISTS blasto_admin_meta");
  await client.end();
  return binding;
}
const engines = [
  { name: "d1", Class: AdminDO, skip: !DatabaseSync,
    env: async () => ({ BLASTO_DATABASE: "d1", DB: fakeD1() }) },
  { name: "hyperdrive", Class: HyperdriveDO,
    skip: !DatabaseSync || (!mysqlUrl && "Set MYSQL_TEST_URL to a disposable database"),
    env: async () => ({ BLASTO_DATABASE: "hyperdrive", HYPERDRIVE: await mysqlBinding() }) },
];
const { sqlite } = DatabaseSync ? await import("../src/adapters/storage.ts") : {};
const newStorage = () => sqlite(":memory:").storage;

function open(env, storage = newStorage(), Class = AdminDO, language = "en") {
  let pending = Promise.resolve(), cookie = "";
  const app = new Class({
    storage,
    waitUntil() {},
    blockConcurrencyWhile(fn) {
      const result = pending.then(fn);
      pending = result.catch(() => {});
      return result;
    },
  }, env);
  async function api(path, body, status = 200) {
    const response = await app.fetch(new Request("https://admin.example/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { cookie, "Accept-Language": language, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
    const data = await response.json();
    assert.equal(response.status, status, path + " " + data.error);
    const header = response.headers.get("set-cookie");
    if (header) cookie = header.split(";")[0];
    return data;
  }
  return { api, storage };
}
const tenant = (name) => ({ name, email: name + "@example.org" });
const names = async (app) => (await app.api("admin/tenants")).tenants.map((t) => t.name).sort();

for (const { name, Class, skip, env: start } of engines) {
  test(name + " takes over Durable Object data and keeps it when the object is lost", { skip }, async () => {
    const before = open({});
    await before.api("auth/setup", user);
    await before.api("admin/tenants", tenant("first"));
    await before.api("recovery/snapshots", { label: "Manual ' \\ 🎉" });

    const env = await start();
    const moved = open(env, before.storage, Class);
    await moved.api("auth/login", user);
    assert.deepEqual(await names(moved), ["first"]);
    const license = { email: "first@example.org", plan: "trial", send_email: true, name: "Zoë ' \\ 🎉" };
    const issued = await moved.api("admin/licenses", license);
    assert.equal(issued.delivery, "outbox");
    await moved.api("admin/invoices", {
      tenant_id: issued.license.tenant_id, license_id: issued.license.id,
      payment_method: "wire", amount_cents: 120000, status: "paid",
    });
    await moved.api("recovery/crash-report", { component: "bots" });
    const views = ["admin/invoices", "admin/tenants", "admin/licenses", "admin/outbox", "admin/audit",
      "recovery/snapshots", "migrations/status"];
    const read = async (app) => {
      const result = {};
      for (const view of views) result[view] = await app.api(view);
      return result;
    };
    const expected = await read(moved);
    assert.equal(expected["admin/outbox"].outbox.length, 1);
    assert.ok(expected["recovery/snapshots"].snapshots.length >= 2);

    const restored = open(env, undefined, Class);
    assert.equal((await restored.api("auth/session")).setup_required, false);
    await restored.api("auth/login", { ...user, password: "wrong password" }, 401);
    await restored.api("auth/login", user);
    const actual = await read(restored);
    // Signing in on the restored object adds its own audit entry.
    const audit = (view) => view["admin/audit"].audit.filter((entry) => entry.action !== "POST /api/auth/login");
    assert.deepEqual(audit(actual), audit(expected));
    delete actual["admin/audit"];
    delete expected["admin/audit"];
    assert.deepEqual(actual, expected);
    assert.equal(actual["admin/invoices"].invoices[0].status, "paid");
    await restored.api("recovery/rollback", {});
    assert.deepEqual((await restored.api("admin/invoices")).invoices, []);
    assert.equal((await restored.api("admin/licenses")).licenses.length, 0);
  });

  test(name + " keeps every write from two active installations", { skip }, async () => {
    const env = await start();
    const a = open(env, undefined, Class), b = open(env, undefined, Class);
    await a.api("auth/setup", user);
    await b.api("auth/login", user);
    await Promise.all([a, b].flatMap((app, side) =>
      [0, 1, 2].map((i) => app.api("admin/tenants", tenant("t" + side + i)))));
    const expected = ["t00", "t01", "t02", "t10", "t11", "t12"];
    assert.deepEqual(await names(a), expected);
    assert.deepEqual(await names(b), expected);
  });
}

test("a failed commit reports an error and leaves no trace", { skip: !DatabaseSync }, async (t) => {
  t.mock.method(console, "error", () => {});
  const DB = fakeD1(), env = { BLASTO_DATABASE: "d1", DB };
  const app = open(env, undefined, AdminDO, "es");
  await app.api("auth/setup", user);
  const { batch } = DB;
  DB.batch = async () => { throw Error("D1_ERROR: Network connection lost"); };
  const failed = await app.api("admin/tenants", tenant("lost"), 503);
  assert.equal(failed.error, "DATABASE_UNAVAILABLE");
  assert.equal(failed.message, catalogs.es.DATABASE_UNAVAILABLE);
  DB.batch = batch;
  assert.deepEqual(await names(app), []);
  await app.api("admin/tenants", tenant("kept"));
  assert.deepEqual(await names(app), ["kept"]);
});

// Lets background delivery finish.
const settle = async () => { for (let i = 0; i < 50; i++) await new Promise(setImmediate); };
// Like Cloudflare, replaces the owner object once an error escapes its gate. D1 stalls until the test ends the outage.
// The held object has its own storage and an alarm that the test fires.
function stalling(t, storage, DB, step) {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const wait = globalThis.setTimeout, waits = [];
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { waits.push(ms); return wait(fn, ms / 100); });
  const never = () => new Promise(() => {});
  const stuck = step === "acknowledgment" ? { ...DB, batch: (list) => DB.batch(list).then(never) }
    : step === "write" ? { ...DB, batch: never } : { ...DB, prepare: () => ({ first: never }) };
  let down = true, objects = 0, owner, alarm = null;
  const env = { BLASTO_DATABASE: "d1", ADMIN: { idFromName: (name) => name, get: (name) => ({
    async fetch(...args) {
      const request = new Request(...args);
      if (name === "held") return held.fetch(request);
      const object = owner;
      try {
        return await object.fetch(request);
      } catch (error) {
        if (object === owner) owner = start(storage);
        throw error;
      }
    },
  }) } };
  const start = (storage) => {
    objects++;
    let pending = Promise.resolve();
    return new AdminDO({
      storage, waitUntil() {},
      blockConcurrencyWhile(fn) {
        // An error breaks the object for good, so requests that still wait fail at once.
        pending = pending.then(fn);
        return pending;
      },
    }, { ...env, DB: down ? stuck : DB });
  };
  const aside = Object.assign(newStorage(), {
    getAlarm: async () => alarm, setAlarm: async (time) => { alarm = time; }, deleteAlarm: async () => { alarm = null; },
  });
  const held = start(aside);
  owner = start(storage);
  const rows = (kind) => DB.db.prepare("SELECT body FROM blasto_admin_records WHERE id LIKE ?").all(kind + ":%")
    .map(({ body }) => JSON.parse(body));
  return {
    waits, aside, rows, owners: () => objects - 1, alarm: () => alarm,
    recover() { down = false; owner = start(storage); },
    async wake() {
      assert.ok(alarm);
      alarm = null;
      await held.alarm();
      await settle();
    },
    send: (path, body, headers = {}) => worker.fetch(new Request("https://admin.example/api/" + path, {
      method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
    }), env),
  };
}
for (const [step, deadline] of [["revision", 3000], ["write", 6000], ["acknowledgment", 6000]])
  test("a waitlist request survives a D1 " + step + " that never answers", { skip: !DatabaseSync }, async (t) => {
    const DB = fakeD1(), app = open({ BLASTO_DATABASE: "d1", DB });
    await app.api("auth/setup", user);
    const { send, waits, rows, recover, wake, aside, alarm } = stalling(t, app.storage, DB, step);
    const headers = { Origin: "https://blasto.dev" };
    const response = await send("v1/waitlist", { name: "Ana", email: "Ana@example.org", source: "website" }, headers);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://blasto.dev");
    const { request } = (await response.json()).data;
    assert.equal(request.status, "pending");
    assert.ok(waits.includes(deadline));
    const stored = step === "acknowledgment" ? 1 : 0;
    assert.equal(rows("waitlist").length, stored);
    // The database is still down, so the signup stays held.
    if (!stored) {
      await wake();
      assert.equal(rows("waitlist").length, 0);
      assert.equal(aside.kv.get("waitlist:" + request.id).email, "ana@example.org");
    }
    recover();
    await wake();
    const [entry, ...others] = rows("waitlist");
    assert.deepEqual([entry.name, entry.email, entry.source, others.length], ["Ana", "ana@example.org", "website", 0]);
    if (!stored) assert.equal(entry.id, request.id);
    assert.deepEqual([rows("outbox").length, rows("waitlist-alert").length], [1, 0]);
    // Only the counters stay, until their window has ended.
    assert.deepEqual([...aside.kv.list({ prefix: "" })].filter(([key]) => !key.startsWith("signup-rate:")), []);
    const later = alarm();
    t.mock.method(Date, "now", () => later);
    await wake();
    assert.deepEqual([[...aside.kv.list({ prefix: "" })], alarm()], [[], null]);
  });

test("held signups keep the checks and merge without losing or repeating anything", { skip: !DatabaseSync }, async (t) => {
  const DB = fakeD1(), app = open({ BLASTO_DATABASE: "d1", DB });
  await app.api("auth/setup", user);
  await app.api("v1/waitlist", { name: "Old", email: "known@example.org", company: "Kept" });
  await settle();
  const { send, rows, recover, wake, aside } = stalling(t, app.storage, DB, "revision");
  const join = (name, email, more) => send("v1/waitlist", { name, email, ...more });
  const invalid = await join("Ana", "wrong", { locale: "es" });
  assert.deepEqual([invalid.status, (await invalid.json()).message], [400, catalogs.es["Invalid email"]]);
  for (let i = 1; i <= 5; i++) assert.equal((await join("Ana " + i, "ana@example.org")).status, 200);
  const limited = await join("Ana 6", "ana@example.org");
  assert.deepEqual([limited.status, (await limited.json()).error], [429, "RATE_LIMITED"]);
  assert.equal((await join("New", "known@example.org")).status, 200);
  assert.equal([...aside.kv.list({ prefix: "waitlist:" })].length, 2);
  recover();
  // The copy arrives, but its confirmation is lost once, so it is sent again.
  const { transactionSync } = aside;
  aside.transactionSync = () => { throw Error("interrupted"); };
  await wake();
  aside.transactionSync = transactionSync;
  await wake();
  assert.deepEqual(rows("waitlist").map(({ name, email, company }) => [name, email, company]).sort(),
    [["Ana 5", "ana@example.org", ""], ["New", "known@example.org", "Kept"]]);
  // One alert for each address, including the one sent before the outage.
  assert.equal(rows("outbox").length, 2);
});

test("a held signup never replaces a newer submission or a decision", { skip: !DatabaseSync }, async (t) => {
  const DB = fakeD1(), app = open({ BLASTO_DATABASE: "d1", DB });
  await app.api("auth/setup", user);
  const { send, rows, recover, wake, aside } = stalling(t, app.storage, DB, "revision");
  for (const email of ["ana@example.org", "bob@example.org"])
    assert.equal((await send("v1/waitlist", { name: "Held", email })).status, 200);
  recover();
  await new Promise((done) => setImmediate(done));
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 1000 });
  assert.equal((await send("v1/waitlist", { name: "Newer", email: "ana@example.org" })).status, 200);
  t.mock.timers.reset();
  // Bob is approved after the copy arrived, but before the held object learns about it.
  const { transactionSync } = aside;
  aside.transactionSync = () => { throw Error("interrupted"); };
  await wake();
  aside.transactionSync = transactionSync;
  await app.api(`admin/waitlist/${rows("waitlist").find(({ name }) => name === "Held").id}/approve`, {});
  await wake();
  assert.deepEqual(rows("waitlist").map(({ name, email, status }) => [name, email, status]).sort(),
    [["Held", "bob@example.org", "approved"], ["Newer", "ana@example.org", "pending"]]);
});

test("a held signup respects a decision about an earlier request", { skip: !DatabaseSync }, async (t) => {
  const DB = fakeD1(), app = open({ BLASTO_DATABASE: "d1", DB });
  await app.api("auth/setup", user);
  const { id } = (await app.api("v1/waitlist", { name: "First", email: "ana@example.org" })).data.request;
  const { send, rows, recover, wake } = stalling(t, app.storage, DB, "revision");
  assert.equal((await send("v1/waitlist", { name: "Again", email: "ana@example.org" })).status, 200);
  recover();
  await new Promise((done) => setImmediate(done));
  await app.api(`admin/waitlist/${id}/approve`, {});
  await wake();
  assert.deepEqual(rows("waitlist").map(({ name, status }) => [name, status]), [["First", "approved"]]);
});

test("every held signup is copied and announced, however many there are", { skip: !DatabaseSync }, async (t) => {
  const DB = fakeD1(), app = open({ BLASTO_DATABASE: "d1", DB });
  await app.api("auth/setup", user);
  const { send, rows, recover, wake } = stalling(t, app.storage, DB, "revision");
  const count = 55;
  await Promise.all(Array.from({ length: count }, (_, i) =>
    send("v1/waitlist", { name: "Guest", email: `guest${i}@example.org` }, { "CF-Connecting-IP": "192.0.2." + i })));
  recover();
  await wake();
  for (let i = 0; i < 40 && rows("waitlist-alert").length; i++) await settle();
  assert.deepEqual([rows("waitlist").length, rows("outbox").length, rows("waitlist-alert").length], [count, count, 0]);
});

test("a held signup stays when the owner object does not accept it", { skip: !DatabaseSync }, async (t) => {
  t.mock.method(console, "error", () => {});
  let alarm = null;
  const storage = Object.assign(newStorage(), { setAlarm: async (time) => { alarm = time; } });
  storage.kv.put("waitlist:a", { id: "a", email: "ana@example.org", updated_at: new Date().toISOString() });
  const missing = { idFromName: (name) => name, get: () => ({ fetch: async () => new Response("{}", { status: 404 }) }) };
  await new AdminDO({ storage }, { ADMIN: missing }).alarm();
  assert.ok(storage.kv.get("waitlist:a"));
  assert.ok(alarm > Date.now());
});

test("the next request sends an alert that was left behind", { skip: !DatabaseSync }, async () => {
  const app = open({});
  await app.api("auth/setup", user);
  app.storage.kv.put("waitlist-alert:lost", ["Subject", "Text"]);
  await app.api("auth/session");
  await settle();
  assert.deepEqual((await app.api("admin/outbox")).outbox.map((mail) => mail.subject), ["Subject"]);
  assert.equal(app.storage.kv.get("waitlist-alert:lost"), undefined);
});

test("a stalled D1 reports an error for a change that must not run twice", { skip: !DatabaseSync }, async (t) => {
  const DB = fakeD1(), app = open({ BLASTO_DATABASE: "d1", DB });
  await app.api("auth/setup", user);
  const { send, owners, recover } = stalling(t, app.storage, DB, "revision");
  // The language in the body wins over the browser's.
  const login = () => send("auth/login", { ...user, locale: "es" }, { "Accept-Language": "en" });
  const failed = await login();
  assert.equal(failed.status, 503);
  const { error, message } = await failed.json();
  assert.equal(error, "DATABASE_UNAVAILABLE");
  assert.equal(message, catalogs.es.DATABASE_UNAVAILABLE);
  assert.equal(owners(), 2);
  recover();
  assert.equal((await login()).status, 200);
});

test("allowed websites can read the error when Admin stays unavailable", async (t) => {
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  const allowed = "https://partner.example";
  let calls = 0;
  const env = { ALLOWED_ORIGINS: allowed, ADMIN: { idFromName: (name) => name, get: () => ({
    async fetch() { calls++; throw new Error("unavailable"); },
  }) } };
  const send = async (path, origin, method = "POST") => {
    calls = 0;
    const response = await worker.fetch(new Request("https://admin.example/api/v1/" + path, {
      method, headers: { Origin: origin }, body: method === "POST" ? "{}" : undefined,
    }), env);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "DATABASE_UNAVAILABLE");
    return [response.headers.get("Access-Control-Allow-Origin"), response.headers.get("Vary"), calls];
  };
  for (const path of ["waitlist", "invites/validate"]) {
    for (const origin of ["https://blasto.dev", allowed])
      assert.deepEqual(await send(path, origin), [origin, "Origin", 2]);
    assert.deepEqual(await send(path, "https://other.example"), [null, "Origin", 2]);
    // A browser sends this first and drops the request if it fails.
    assert.deepEqual(await send(path, allowed, "OPTIONS"), [allowed, "Origin", 2]);
  }
  assert.deepEqual(await send("invites/redeem", "https://blasto.dev"), [null, null, 1]);
});

test("a database from another installation is never overwritten", { skip: !DatabaseSync }, async () => {
  const env = { BLASTO_DATABASE: "d1", DB: fakeD1() };
  await open(env).api("auth/setup", user);
  const dump = () => env.DB.db.prepare("SELECT * FROM blasto_admin_records ORDER BY kind,id").all();
  const before = dump();
  const other = open({});
  await other.api("auth/setup", user);
  assert.equal((await open(env, other.storage).api("auth/session", undefined, 503)).error, "DATABASE_MISMATCH");
  assert.deepEqual(dump(), before);
});

test("returning to the Durable Object keeps its data and forgets the old database", { skip: !DatabaseSync }, async () => {
  const env = { BLASTO_DATABASE: "d1", DB: fakeD1() };
  const app = open(env);
  await app.api("auth/setup", user);
  const local = open({}, app.storage);
  await local.api("auth/login", user);
  await local.api("admin/tenants", tenant("local"));
  assert.equal((await open(env, app.storage).api("auth/session", undefined, 503)).error, "DATABASE_MISMATCH");
  const moved = open({ ...env, DB: fakeD1() }, app.storage);
  await moved.api("auth/login", user);
  assert.deepEqual(await names(moved), ["local"]);
});

test("an incomplete database choice fails instead of using the Durable Object", { skip: !DatabaseSync }, async () => {
  for (const [env, Class] of [
    [{ BLASTO_DATABASE: "d1" }],
    [{ BLASTO_DATABASE: "hyperdrive" }, HyperdriveDO],
    [{ BLASTO_DATABASE: "hyperdrive", HYPERDRIVE: {} }],
    [{ BLASTO_DATABASE: "mysql" }],
  ]) {
    const { error, message } = await open(env, undefined, Class).api("auth/session", undefined, 503);
    assert.equal(error, "DATABASE_NOT_CONFIGURED");
    assert.equal(message, catalogs.en.DATABASE_NOT_CONFIGURED);
  }
});

const hyperdriveId = "0123456789abcdef0123456789abcdef";
const d1Id = "01234567-89ab-cdef-0123-456789abcdef";
test("setup recommends Hyperdrive with MySQL and writes either choice", (t) => {
  const root = mkdtempSync(tmpdir() + "/setup-");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = root + "/wrangler.jsonc";
  copyFileSync(new URL("../wrangler.jsonc", import.meta.url), path);
  // File-backed standard streams also work in runners that disable socket pairs.
  const run = (args, input = "", locale = "en") => {
    writeFileSync(root + "/input", input);
    const stdio = [openSync(root + "/input", "r"), openSync(root + "/output", "w"), openSync(root + "/error", "w")];
    try {
      const result = spawnSync(process.execPath, [
        fileURLToPath(new URL("../scripts/setup.mjs", import.meta.url)), "--config", path, "--locale", locale, ...args,
      ], { stdio });
      if (result.error) throw result.error;
      return { status: result.status, stdout: readFileSync(root + "/output", "utf8"), stderr: readFileSync(root + "/error", "utf8") };
    } finally {
      stdio.forEach(closeSync);
    }
  };
  const load = () => {
    const { config, error } = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
    assert.equal(error, undefined);
    return config;
  };
  const original = load();

  const prompted = run([], "\n" + hyperdriveId + "\n");
  assert.equal(prompted.status, 0, prompted.stderr);
  assert.match(prompted.stdout, /1\. hyperdrive: Hyperdrive with MySQL \(recommended\).*\n\s*2\. d1: Cloudflare D1/);
  assert.match(prompted.stdout, /--caching-disabled/);
  assert.deepEqual(load(), {
    ...original, main: "src/hyperdrive.ts", vars: { BLASTO_DATABASE: "hyperdrive" },
    hyperdrive: [{ binding: "HYPERDRIVE", id: hyperdriveId }], compatibility_flags: ["nodejs_compat"],
  });

  const flags = run(["--database", "d1", "--id", d1Id], "", "es");
  assert.equal(flags.status, 0, flags.stderr);
  assert.ok(flags.stdout.includes(catalogs.es["database.copied"]));
  assert.deepEqual(load(), {
    ...original, vars: { BLASTO_DATABASE: "d1" }, compatibility_flags: ["nodejs_compat"],
    d1_databases: [{ binding: "DB", database_name: "blasto-admin", database_id: d1Id }],
  });
  assert.match(readFileSync(path, "utf8"), /\/\/ ,"send_email"/);

  const saved = readFileSync(path, "utf8");
  for (const args of [["--database", "postgres", "--id", d1Id], ["--database", "d1", "--id", hyperdriveId], []])
    assert.equal(run(args).status, 1);
  assert.equal(readFileSync(path, "utf8"), saved);
});
