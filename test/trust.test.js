import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript } from "./page.js";

register("../scripts/loader.mjs", import.meta.url);
const { handle } = await import("../src/app.ts");
const { renderHtml } = await import("../src/ui.ts");
const { catalogs } = await import("../src/i18n.ts");
const { formatDateTime } = await import("../src/datetime.ts");
const spec = JSON.parse(readFileSync(new URL("../spec/service.blastospec", import.meta.url)));
const [core] = spec.consumes;
const features = {
  api_version: "v1",
  base: "/api/trust",
  ...Object.fromEntries(core.capabilities.map(key => [key, true])),
};
const discovery = (flags = features) => ({
  api_version: "2026-12-22",
  capabilities: { trust_guardrails: flags },
});
const success = fields => Response.json({ ok: true, api_version: "v1", ...fields });
const origin = "https://core.example";
const config = {
  CORE_URL: origin,
  CORE_API_TOKEN: "test-bearer",
  BLASTO_CORE_USER_IDS: "u1, u2",
};
const adminUrl = "https://admin.example/api/admin/trust/";

function client(t, env = config) {
  const sid = "a".repeat(64);
  const storage = new Map([
    ["owner", { generation: "test" }],
    ["session:" + sid, { generation: "test", until: Date.now() + 60000 }],
  ]);
  const calls = [], discoveryCalls = [];
  let gated = false;
  const fixture = {
    discovery: discovery(),
    respond: () => success({}),
    calls, discoveryCalls, storage,
    async send(path, body, method = body ? "POST" : "GET", headers = {}, raw = false) {
      const request = new Request(adminUrl + path, {
        method,
        headers: { cookie: "blasto_session=" + sid, "Content-Type": "application/json", ...headers },
        body: raw ? body : JSON.stringify(body),
      });
      return handle(request, storage, env, async fn => {
        gated = true;
        try { return await fn(); } finally { gated = false; }
      });
    },
  };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const request = new Request(url, options);
    if (url === origin + "/api/capabilities") {
      discoveryCalls.push({ request, gated });
      return Response.json(fixture.discovery);
    }
    calls.push({ request, gated });
    return fixture.respond(request);
  });
  return fixture;
}

test("v5 consumer maps only the documented owner routes, with no public proxy", async t => {
  const c = client(t);
  for (const { path, method, requires } of core.endpoints) {
    assert.ok(core.capabilities.includes(requires));
    assert.ok(spec.provides[0].endpoints.some(e =>
      e.path === path.replace("/api/", "/api/admin/") && e.method === method && e.auth === "owner"));
  }
  assert.equal((await c.send("capabilities", undefined, "GET", { cookie: "" })).status, 401);
  assert.equal((await c.send("dry-run", {}, "POST", { origin: "https://other.example" })).status, 403);
  assert.equal((await c.send("usage", undefined, "GET", { "X-Blasto-User-Id": "other" })).status, 403);
  for (const path of ["actions/commit", "evaluate", "usage/record", "breakers/signals"])
    assert.equal((await c.send(path, {})).status, 404);
  assert.equal((await c.send("leases")).status, 404);
  assert.equal(c.discoveryCalls.length + c.calls.length, 0);
});

test("Core URL and token independently prefer the new names and accept legacy settings", async t => {
  const legacy = { BLASTO_CORE_URL: origin, BLASTO_CORE_TOKEN: config.CORE_API_TOKEN };
  for (const overrides of [
    {},
    { CORE_URL: "", CORE_API_TOKEN: "" },
    { CORE_URL: origin, BLASTO_CORE_URL: "https://old.example" },
    { CORE_API_TOKEN: config.CORE_API_TOKEN, BLASTO_CORE_TOKEN: "old-bearer" },
    { ...config, BLASTO_CORE_URL: "https://old.example", BLASTO_CORE_TOKEN: "old-bearer" },
  ]) {
    await t.test(Object.keys(overrides).join(", ") || "legacy only", async t => {
      const c = client(t, { ...legacy, ...overrides });
      assert.equal((await c.send("usage")).status, 200);
      const [{ request }] = c.calls;
      assert.equal(request.url, origin + "/api/trust/usage");
      assert.equal(request.headers.get("authorization"), "Bearer " + config.CORE_API_TOKEN);
    });
  }
});

test("missing configuration, old Core, unknown versions and partial flags fail closed", async t => {
  const env = {};
  const c = client(t, env);
  const discover = async () => (await c.send("capabilities")).json();
  assert.equal((await discover()).trust_guardrails, null);
  Object.assign(env, config, { CORE_URL: "http://core.example" });
  assert.equal((await discover()).trust_guardrails, null);
  assert.equal(c.discoveryCalls.length, 0);
  Object.assign(env, config);
  for (const data of [
    { capabilities: [] },
    { ...discovery(), api_version: "older" },
    discovery({ ...features, api_version: "v2" }),
    discovery({ ...features, base: "https://other.example" }),
  ]) {
    c.discovery = data;
    assert.equal((await discover()).trust_guardrails, null);
    assert.equal((await c.send("kill-switch/pause", { scope: "user" })).status, 503);
  }
  c.discovery = discovery({ api_version: "v1", base: core.base, audit: true, undo: "true", future: true });
  const result = await discover();
  assert.deepEqual(result.user_ids, ["u1", "u2"]);
  assert.equal(result.trust_guardrails.audit, true);
  assert.equal(result.trust_guardrails.undo, false);
  assert.equal(result.trust_guardrails.approvals, false);
  assert.equal(result.trust_guardrails.future, undefined);
  assert.equal((await c.send("audit/abc/undo", {})).status, 503);
  assert.equal((await c.send("audit?risk_tier=read")).status, 503);
  assert.equal(c.calls.length, 0);
  assert.ok(c.discoveryCalls.every(({ request, gated }) =>
    !gated && !request.headers.has("authorization") && !request.headers.has("cookie")));
});

test("Core bearer, principal, opaque IDs and v1 fields stay within the selected operation", async t => {
  const c = client(t);
  const id = encodeURIComponent("a/b?#:% í");
  c.respond = () => success({ approval: { id, status: "approved" }, extra: true });
  const response = await c.send("approvals/" + id + "/approve", { locale: "es", reason: "OK" }, "POST", {
    "X-Blasto-User-Id": "u2", Authorization: "ignored",
  });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: true, api_version: "v1", approval: { id, status: "approved" } });
  const [{ request, gated }] = c.calls;
  assert.equal(gated, false);
  assert.equal(request.url, origin + "/api/trust/approvals/" + id + "/approve");
  assert.equal(request.redirect, "error");
  assert.equal(request.headers.get("authorization"), "Bearer " + config.CORE_API_TOKEN);
  assert.equal(request.headers.get("X-Blasto-User-Id"), "u2");
  assert.equal(request.headers.get("origin"), origin);
  assert.equal(request.headers.get("cookie"), null);
  assert.equal(request.headers.get("X-Blasto-Surface"), "admin");
  assert.deepEqual(await request.json(), { reason: "OK", surface: "admin" });
  const query = "?status=pending&bot=b&user=u&risk_tier=high_risk";
  await c.send("approvals" + query);
  assert.equal(c.calls[1].request.url, origin + core.base + "/approvals" + query);
  assert.equal(c.calls[1].request.headers.get("X-Blasto-User-Id"), null);
  assert.equal(c.storage.size, 2);
});

test("policy, context, scopes, pause and breaker boundaries match Core", async t => {
  const c = client(t);
  const policy = {
    scope: "bot", bot_id: "b", daily: { spend_usd: 0.000001, tokens: 0 },
    monthly: { tool_calls: 25, outbound_actions: 2 },
  };
  const lease = { bot_id: "b", task_id: "t", scopes: ["email:read", "tasks:write"] };
  const rule = { bot_id: "b", service: "mail", signal: "invariant", threshold: 10000, window_seconds: 86400 };
  for (const [path, body, method] of [
    ["caps", { scope: "bot" }, "PUT"],
    ["caps", { ...policy, daily: { tokens: 1.5 } }, "PUT"],
    ["caps", { ...policy, daily: { tokens: Number.MAX_SAFE_INTEGER + 1 } }, "PUT"],
    ["caps", { ...policy, monthly: { spend_usd: 0.0000001 } }, "PUT"],
    ["caps", { ...policy, monthly: { tool_calls: -1 } }, "PUT"],
    ["leases", { ...lease, scopes: ["email:*"] }],
    ["leases", { ...lease, ttl_seconds: 901 }],
    ["leases/verify", lease],
    ["kill-switch/pause", { scope: "org" }],
    ["kill-switch/pause", { scope: "user", scope_id: "u" }],
    ["kill-switch/resume", { scope: "user", reason: " " }],
    ["breakers", { ...rule, threshold: 0 }, "PUT"],
    ["breakers", { ...rule, window_seconds: 86401 }, "PUT"],
    ["breakers/a/reset", { reason: "a".repeat(1001) }],
    ["approvals/a/deny", { actor: "other" }],
    ["audit/a/undo", { undo: {} }],
    ["dry-run", { action: "email.send", payload: [] }],
    ["usage?lease_token=ignored"],
    ["audit?limit=1001"],
    ["audit?from=2026-01-01"],
  ]) {
    const r = await c.send(path, body, method);
    assert.equal(r.status, 400, path);
    assert.equal((await r.json()).code, "invalid_request");
  }
  // JSON.stringify turns Infinity into null, so send the raw number that JSON.parse overflows.
  for (const [path, method, body] of [
    ["caps", "PUT", '{"scope":"user","daily":{"spend_usd":1e309}}'],
    ["caps", "PUT", '{"scope":"user","monthly":{"spend_usd":-1e309}}'],
    ["dry-run", "POST", '{"action":"email.send","usage":{"spend_usd":1e309}}'],
  ]) {
    const r = await c.send(path, body, method, {}, true);
    assert.equal(r.status, 400, body);
    assert.equal((await r.json()).code, "invalid_request");
  }
  assert.equal(c.calls.length, 0);
  for (const [path, body, method] of [
    ["caps", policy, "PUT"],
    ["caps", { scope: "user", daily: {}, monthly: {} }, "PUT"],
    ["caps", { scope: "tenant", daily: { tokens: 5 } }, "PUT"],
    ["breakers", rule, "PUT"],
    ["breakers/a/reset", { reason: "resolved" }],
    ["leases", { ...lease, ttl_seconds: 900 }],
    ["leases/verify", { ...lease, lease_token: "fixture" }],
    ["leases/a/revoke", {}],
    ["kill-switch/pause", { scope: "store", scope_id: "s" }],
    ["kill-switch/resume", { scope: "user", reason: "resolved" }],
    ["dry-run", { action: "email.send", risk_tier: "high_risk", usage: { outbound_actions: 1 } }],
  ]) {
    const r = await c.send(path, body, method);
    assert.equal(r.status, 200, path);
    const request = c.calls.at(-1).request;
    assert.equal(request.url, origin + core.base + "/" + path);
    assert.equal(request.method, method || "POST");
    assert.deepEqual(await request.json(), method === "PUT" ? body : { ...body, surface: "admin" });
  }
});

test("both export formats retain audit bounds and filters, CSV is streamed as an attachment", async t => {
  const c = client(t);
  const query = "?actor=u&bot=b&tenant=t&action=caps.update&risk_tier=write_reversible" +
    "&surface=pulse&from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z&q=a%26b&limit=1000";
  const csv = "id,at\n1,2026-01-01T00:00:00Z\n";
  c.respond = req => req.url.endsWith("csv")
    ? new Response(csv, { headers: { "Content-Type": "text/csv" } })
    : success({ entries: [{ id: "1" }] });
  for (const suffix of [query, "/export" + query + "&format=json", "/export" + query + "&format=csv"]) {
    const r = await c.send("audit" + suffix);
    assert.equal(c.calls.at(-1).request.url, origin + core.base + "/audit" + suffix);
    if (suffix.endsWith("csv")) {
      assert.match(r.headers.get("content-disposition"), /attachment/);
      assert.equal(await r.text(), csv);
    } else assert.deepEqual((await r.json()).entries, [{ id: "1" }]);
  }
});

test("Core errors retain status, code and details with a localized message and no write retries", async t => {
  const c = client(t);
  for (const [status, code] of [[401, "unauthorized"], [403, "forbidden"], [409, "approval_required"], [429, "cap_exceeded"]]) {
    c.respond = () => Response.json({
      ok: false, api_version: "v1", code, error: "Core error", frozen: true, metric: "tokens",
    }, { status });
    const r = await c.send("dry-run", { action: "jobs.run", locale: "es-MX" });
    assert.equal(r.status, status);
    const data = await r.json();
    assert.equal(data.code, code);
    assert.equal(data.message, catalogs.es["trust.error." + code]);
    assert.equal(data.frozen, true);
    assert.equal(data.metric, "tokens");
  }
  c.respond = () => Response.json({ ok: true, api_version: "v2" });
  assert.equal((await c.send("kill-switch/pause", { scope: "user" })).status, 502);
  c.respond = () => { throw new Error("private"); };
  const r = await c.send("leases/a/revoke", {});
  assert.equal(r.status, 502);
  assert.doesNotMatch(await r.text(), /private/);
  assert.equal(c.calls.length, 6);
});

const at = "2026-12-22T16:45:00Z";
const windowUsage = {
  scope: "bot", bot_id: "b", period: "daily", date: "2026-12-22",
  metric: "spend_usd", used: 9.125, limit: 10, remaining: 0.875,
};
async function dashboard(flags = features) {
  const elements = {}, calls = [];
  const dialogForm = { isConnected: true, querySelector: () => ({}) };
  elements["#modal"] = {
    showModal() { this.open = true; },
    close() { this.open = false; },
    replaceChildren() { this.innerHTML = ""; },
    querySelector: () => dialogForm,
  };
  const document = {
    documentElement: {},
    querySelector: selector => elements[selector] ??= {},
  };
  const entry = { at, surface: "pulse", action: "leases.issue", risk_tier: "write_reversible", undo: { lease: "l" } };
  const alert = { id: "event", at, signal: "error", service: "calendar", source: "vibe" };
  const lease = {
    id: "l/1", bot_id: "b", task_id: "t", user: "u1", scopes: ["email:read"],
    expires_at: 4102444800, revoked: false, surface: "admin",
  };
  const pending = {
    id: "a:b/c", action: "email.send", created_at: at, user: "<u>", status: "pending",
    preview: { text: "<script>", at }, surface: "web", risk_tier: "high_risk",
  };
  const data = {
    "auth/session": { authenticated: true },
    "admin/overview": {},
    "admin/tenants": { tenants: [] },
    "admin/licenses": { licenses: [] },
    capabilities: { trust_guardrails: flags, user_ids: ["u1"] },
    approvals: { approvals: [pending, { ...pending, id: "final", status: "consumed" }] },
    "kill-switch": { paused: true, stops: [{ id: "s", scope: "bot", scope_id: "b", at }] },
    "kill-switch/pause": { drained: { jobs: 1, approvals: 2, leases: 3 } },
    caps: { policies: [{ id: "p", scope: "user", daily: { tokens: 0 }, monthly: {} }] },
    usage: {
      headroom: [windowUsage, { ...windowUsage, metric: "tokens", used: 0, limit: 0, remaining: 0 }],
      alerts: [75, 90].map(threshold => ({ ...windowUsage, threshold })),
      frozen: true,
    },
    audit: { entries: [
      { ...entry, id: "inverse?" },
      { ...entry, id: "read", risk_tier: "read" },
      { ...entry, id: "missing", undo: undefined },
    ] },
    "audit/inverse%3F/undo": { undone: true, audit_id: "inv" },
    leases: { lease, lease_token: "fixture-token" },
    "leases/verify": { lease, valid: true },
    "leases/l%2F1/revoke": { lease: { ...lease, revoked: true } },
    breakers: { rules: [{ id: "r", open: true, signal: "error", threshold: 3, window_seconds: 60 }], alerts: [alert, alert] },
    "dry-run": { decision: "deny", code: "paused", preview: {}, risk_tier: "high_risk", side_effects: [], headroom: [] },
  };
  let poll;
  const context = {
    document, navigator: {}, URLSearchParams,
    BlastoUI: blastoUi(),
    FormData: class {
      constructor(f) { return Object.entries(f.values); }
    },
    fetch: async (url, init) => {
      const path = url.replace(/^\/api\/(?:admin\/trust\/)?/, "");
      calls.push({ path, ...init });
      return { ok: true, json: async () => data[path.split("?")[0]] || {} };
    },
    setTimeout(fn, ms) { if (ms === 15000) poll = fn; return ms; },
    clearTimeout(ms) { if (ms === 15000) poll = null; },
  };
  const html = renderHtml("es", true);
  await runInNewContext(pageScript(html), context);
  const click = act => document.onclick({ target: { closest: () => ({ dataset: { act } }) } });
  await click("tab:8");
  const submit = async (kind, values) => {
    const output = {}, result = {};
    const target = {
      dataset: { trust: kind }, values, isConnected: true,
      querySelector: selector => selector === "output" ? output : result,
    };
    await document.onsubmit({ target, preventDefault() {}, submitter: { value: "" } });
    return { output: result.textContent, result: result.innerHTML };
  };
  return {
    click, calls, document, submit, poll: () => poll?.(),
    async save(values) {
      dialogForm.values = values;
      await dialogForm.onsubmit({ preventDefault() {} });
    },
    get modal() { return elements["#modal"].innerHTML; },
    get page() { return elements["#root"].innerHTML; },
    get results() { return elements["#trust-results"]?.innerHTML; },
    get stops() { return elements["#trust-stops"]?.innerHTML; },
  };
}

test("dashboard degrades without discovery and hides unsupported operations", async () => {
  const old = await dashboard(null);
  assert.ok(old.page.includes(catalogs.es["trust.unavailable"]));
  assert.equal(old.calls.at(-1).path, "capabilities");
  const partial = await dashboard({ api_version: "v1", base: core.base, audit: true });
  assert.ok(partial.page.includes(catalogs.es["trust.audit"]));
  assert.doesNotMatch(partial.page, /trust:section:approvals|data-trust="pause"|name="risk_tier"/);
  assert.doesNotMatch(partial.results, /trust:undo/);
});

test("dashboard localizes decisions and scoped stops, escapes previews and polls only while visible", async () => {
  const ui = await dashboard();
  assert.ok(ui.results.includes(formatDateTime(at, "es")));
  assert.ok(ui.stops.includes(formatDateTime(at, "es")));
  assert.ok(ui.results.includes(catalogs.es["trust.high_risk"]));
  assert.match(ui.results, /&lt;script&gt;/);
  assert.doesNotMatch(ui.results, /<script>|2026-12-22|trust:approve:final|trust:deny:final/);
  assert.match(ui.results, /trust:approve:a%3Ab%2Fc/);
  await ui.click("trust:approve:a%3Ab%2Fc");
  assert.equal(ui.calls.filter(c => c.path === "approvals/a%3Ab%2Fc/approve").length, 1);
  const { output } = await ui.submit("pause", { scope: "org", scope_id: "abc" });
  assert.match(output, /1.*2.*3/);
  assert.equal(ui.calls.filter(c => c.path === "kill-switch/pause").length, 1);
  await ui.document.onchange({ target: { name: "principal", value: "u1" } });
  assert.equal(ui.calls.at(-1).headers["X-Blasto-User-Id"], "u1");
  await ui.document.onchange({ target: { id: "language", value: "en" } });
  assert.ok(ui.results.includes(formatDateTime(at, "en")));
  await ui.poll();
  assert.equal(ui.calls.at(-1).path, "approvals");
  await ui.click("tab:0");
  const count = ui.calls.length;
  await ui.poll();
  assert.equal(ui.calls.length, count);
});

test("usage windows, reversible audit, redaction, breaker alerts and dry-run use Core data", async () => {
  const ui = await dashboard();
  await ui.click("trust:section:hard_caps");
  await ui.submit("filter", { bot_id: "bot/1" });
  assert.equal(ui.calls.at(-1).path, "usage?bot_id=bot%2F1");
  assert.match(ui.results, /9,125/);
  for (const threshold of [75, 90, 100]) assert.ok(ui.results.includes(threshold + ""));
  assert.ok(ui.results.includes(catalogs.es["trust.frozen"]));
  assert.doesNotMatch(ui.results, /2026-12-22/);
  await ui.click("trust:section:audit");
  await ui.submit("filter", { actor: "a", from: "2026-02-01T12:30", rowLimit: "50" });
  const query = new URLSearchParams(ui.calls.at(-1).path.split("?")[1]);
  assert.equal(query.get("from"), new Date("2026-02-01T12:30").toISOString());
  assert.equal(query.get("limit"), "50");
  assert.equal(query.get("actor"), "a");
  assert.equal(ui.results.match(/trust:undo:/g).length, 1);
  await ui.click("trust:undo:inverse%3F");
  assert.ok(ui.calls.some(c => c.path === "audit/inverse%3F/undo"));
  await ui.click("trust:section:scoped_leases");
  assert.ok(ui.results.includes(catalogs.es["trust.redaction"]));
  await ui.click("trust:section:circuit_breakers");
  assert.equal(ui.results.match(/>calendar</g).length, 1);
  assert.ok(ui.results.includes(catalogs.es["trust.vibe"]));
  assert.match(ui.results, /trust:reset:r/);
  await ui.click("trust:section:dry_run");
  const { result } = await ui.submit("dry", { action: "email.send", "usage.tokens": "0", payload: "{}" });
  assert.ok(result.includes(catalogs.es["trust.error.paused"]));
  assert.equal(ui.calls.at(-1).path, "dry-run");
  assert.deepEqual(JSON.parse(ui.calls.at(-1).body), { action: "email.send", payload: {}, usage: { tokens: 0 } });
  assert.ok(!ui.calls.some(c => /commit|evaluate|usage\/record/.test(c.path)));
});

test("lease tokens appear once, metadata is scoped to the selected user and revocation uses the ID", async () => {
  const ui = await dashboard();
  await ui.click("trust:section:scoped_leases");
  await ui.click("trust:issue");
  const context = { bot_id: "b", task_id: "t", scopes: "email:read" };
  await ui.save({ ...context, ttl_seconds: "60" });
  const issue = ui.calls.find(c => c.path === "leases");
  assert.deepEqual(JSON.parse(issue.body), { ...context, scopes: ["email:read"], ttl_seconds: 60 });
  assert.match(ui.modal, /fixture-token/);
  assert.ok(ui.results.includes(formatDateTime(4102444800000, "es")));
  await ui.click("close");
  assert.doesNotMatch(ui.modal + ui.results, /fixture-token/);
  await ui.document.onchange({ target: { name: "principal", value: "u1" } });
  assert.doesNotMatch(ui.results, /email:read/);
  await ui.click("trust:verify");
  await ui.save({ ...context, lease_token: "fixture-token" });
  assert.match(ui.results, /trust:revoke:l%2F1/);
  await ui.click("trust:revoke:l%2F1");
  await ui.save({ reason: "finished" });
  assert.ok(ui.results.includes(catalogs.es.revoked));
  assert.ok(ui.calls.every(c => !c.path.includes("fixture-token")));
  assert.doesNotMatch(ui.results, /trust:revoke:l%2F1/);
});

test("reset and resume are distinct writes, each carrying the operator's reason", async () => {
  const ui = await dashboard();
  await ui.click("trust:section:circuit_breakers");
  await ui.click("trust:reset:r");
  await ui.save({ reason: "fixed" });
  const writes = () => ui.calls.filter(c => c.method === "POST");
  assert.deepEqual(writes().map(c => c.path), ["breakers/r/reset"]);
  assert.deepEqual(JSON.parse(writes()[0].body), { reason: "fixed" });
  await ui.click("trust:resume:s");
  await ui.save({ reason: "verified" });
  assert.equal(writes()[1].path, "kill-switch/resume");
  assert.deepEqual(JSON.parse(writes()[1].body), { scope: "bot", scope_id: "b", reason: "verified" });
});
