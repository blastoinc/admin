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


test("the Trust tab links to Blasto Core and does not repeat the Core console", async () => {
  const { switcherApps } = await import("../src/app-switcher.ts");
  const apps = switcherApps({}, new URL("https://admin.blasto.dev/"));
  const elements = {}, calls = [];
  const document = { documentElement: {}, querySelector: (selector) => elements[selector] ??= {} };
  await runInNewContext(pageScript(renderHtml("es", true, "", apps)), {
    document, navigator: {}, BlastoUI: blastoUi(),
    fetch: async (url, init) => {
      calls.push([init.method, url]);
      return { ok: true, json: async () => url === "/api/auth/session?view=dashboard" ? { authenticated: true } : { tenants: [], licenses: [] } };
    },
  });
  await document.onclick({ target: { closest: () => ({ dataset: { act: "tab:7" } }) } });
  const html = elements["#root"].innerHTML;
  const core = apps.find((app) => app.id === "core");
  assert.ok(html.includes(catalogs.es["trust.help"]));
  assert.ok(html.includes('href="' + core.web_url + '"'));
  assert.ok(html.includes(catalogs.es["trust.open"]));
  assert.doesNotMatch(html, /trust:section:|data-trust=|dry-run|circuit_breakers|lease/i);
  assert.ok(!calls.some(([, url]) => String(url).includes("/trust")));
});
