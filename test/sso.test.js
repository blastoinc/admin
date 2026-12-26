import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { AdminDO, dispatch } = await import("../src/index.ts");
const { renderHtml } = await import("../src/ui.ts");
const { catalogs: { en, es } } = await import("../src/i18n.ts");

const issuer = "https://core.example", origin = "https://admin.example";
const denied = "Operator permission required in Blasto Core";
const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";
const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
const pair = () => crypto.subtle.generateKey(
  { ...rsa, modulusLength: 2048, publicExponent: Uint8Array.of(1, 0, 1) }, true, ["sign", "verify"]);
const keys = await pair(), otherKeys = await pair();
const base64 = (data) => Buffer.from(data).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);
async function jwt(claims, typ = "JWT", { privateKey } = keys, alg = "RS256") {
  const body = [{ alg, kid: "test", typ }, { iss: issuer, aud: "admin", iat: seconds(), exp: seconds() + 300, ...claims }]
    .map((part) => base64(JSON.stringify(part))).join(".");
  return body + "." + base64(await crypto.subtle.sign(rsa, privateKey, Buffer.from(body)));
}
const logoutToken = (claims = {}, ...rest) =>
  jwt({ sid: "core-sid", jti: "1", events: { [logoutEvent]: {} }, ...claims }, ...rest);

function client(settings = {}) {
  const map = new Map(), calls = [], jar = new Map(), tasks = [];
  const kv = {
    get: (k) => structuredClone(map.get(k)),
    put: (k, v) => map.set(k, structuredClone(v)),
    delete: (k) => map.delete(k),
    list: ({ prefix }) => structuredClone([...map].filter(([k]) => k.startsWith(prefix))),
  };
  let gated = false, resets = 0, nonce;
  const core = {
    calls, down: false, idToken: {}, token: null,
    user: { active: true, sub: "u1", username: "ada", email: "ada@example.org", core_role: "member",
      app_role: "operator", permissions: ["admin:read", "admin:operate"] },
    async fetch(request) {
      const url = new URL(request.url);
      const form = new URLSearchParams(await request.text());
      assert.equal(url.origin, issuer);
      assert.equal(gated, false, "Core must be called outside the gate");
      calls.push({ path: url.pathname, form });
      if (core.down) throw Error("offline");
      if (url.pathname === "/api/profile/theme") {
        assert.equal(request.headers.get("Authorization"), "Bearer core-sid");
        if (!core.profile) return new Response(null, { status: 404 });
        if (request.method === "PUT") Object.assign(core.profile, JSON.parse([...form.keys()][0]));
        return Response.json(core.profile);
      }
      if (url.pathname === "/.well-known/jwks.json")
        return Response.json({ keys: [{ ...await crypto.subtle.exportKey("jwk", keys.publicKey), kid: "test" }] });
      assert.equal(request.method, "POST");
      assert.equal(form.get("client_id"), "admin");
      assert.equal(form.get("client_secret"), "test-only");
      if (url.pathname === "/token")
        return core.token ??
          Response.json({ id_token: await jwt({ sid: "core-sid", sub: "u1", nonce, ...core.idToken }) });
      if (url.pathname === "/introspect") {
        assert.equal(form.get("token"), "core-sid");
        assert.equal(form.get("app"), "admin");
        return Response.json(core.user);
      }
      assert.equal(url.pathname, "/revoke");
      return new Response(null, { status: 200 });
    },
  };
  const env = { CORE_SSO_URL: issuer + "/", CORE_SSO_CLIENT_SECRET: "test-only", CORE: core, ...settings };
  const app = new AdminDO({
    storage: { kv, transactionSync: (fn) => fn() },
    waitUntil: (task) => tasks.push(task),
    async blockConcurrencyWhile(fn) {
      gated = true;
      try {
        return await fn();
      } catch (error) {
        resets++;
        throw error;
      } finally {
        gated = false;
      }
    },
  }, env);
  async function send(path, { body, headers = {}, method = body === undefined ? "GET" : "POST" } = {}) {
    const url = path.startsWith("/") ? origin + path : origin + "/api/" + path;
    const response = await app.fetch(new Request(url, {
      method,
      headers: {
        cookie: [...jar].map((item) => item.join("=")).join("; "),
        ...(!(body instanceof URLSearchParams) && { "Content-Type": "application/json" }), ...headers,
      },
      body: body instanceof URLSearchParams ? body : JSON.stringify(body),
    }));
    await Promise.all(tasks);
    for (const header of response.headers.getSetCookie()) {
      assert.match(header, /; HttpOnly; Path=\/; SameSite=Lax; Max-Age=\d+; Secure$/);
      const [, name, value] = header.match(/^([^=]+)=([^;]*)/);
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    assert.equal(resets, 0, "An error escaped the gate");
    return response;
  }
  async function start() {
    const response = await send("auth/sso/login");
    assert.equal(response.status, 302);
    const url = new URL(response.headers.get("location"));
    nonce = url.searchParams.get("nonce");
    return { response, query: url.searchParams, url };
  }
  const callback = (query) => send("auth/sso/callback?" + new URLSearchParams(query));
  return {
    core, map, jar, send, start, callback,
    setNonce(response) { nonce = new URL(response.headers.get("location")).searchParams.get("nonce"); },
    async login() {
      const { query } = await start();
      return callback({ code: "test-code", state: query.get("state") });
    },
    json: async (path, options) => (await send(path, options)).json(),
    page: () => send("/"),
    sessions: () => [...map.keys()].filter((key) => key.startsWith("session:")),
    count: (path) => calls.filter((call) => call.path === path).length,
  };
}
function clock(t) {
  const real = Date.now;
  let offset = 0;
  t.mock.method(Date, "now", () => real() + offset);
  return (ms) => { offset += ms; };
}

test("Core sign-in uses PKCE, state and nonce and starts an operator session", async () => {
  const c = client();
  const before = await c.json("auth/session");
  assert.equal(before.authenticated, false);
  assert.equal(before.setup_required, false);
  assert.equal(before.sso_enabled, true);
  assert.equal(before.sso_login_url, "/api/auth/sso/login");
  assert.equal(before.sso_auto, true);

  const { response, url, query } = await c.start();
  assert.equal(url.origin + url.pathname, issuer + "/authorize");
  assert.equal(url.searchParams.get("prompt"), null);
  assert.match(response.headers.getSetCookie().find((header) => header.startsWith("blasto_sso_state=")),
    /^blasto_sso_state=.*Max-Age=300; Secure$/);
  assert.deepEqual(
    ["response_type", "client_id", "redirect_uri", "scope", "code_challenge_method"].map((key) => query.get(key)),
    ["code", "admin", origin + "/api/auth/sso/callback", "openid profile email", "S256"],
  );
  const done = await c.callback({ code: "test-code", state: query.get("state") });
  assert.equal(done.status, 302);
  assert.equal(done.headers.get("location"), "/");
  assert.ok(c.jar.has("blasto_session") && !c.jar.has("blasto_sso_state"));

  const { form } = c.core.calls.find((call) => call.path === "/token");
  assert.equal(form.get("grant_type"), "authorization_code");
  assert.equal(form.get("code"), "test-code");
  assert.equal(form.get("redirect_uri"), origin + "/api/auth/sso/callback");
  const digest = await crypto.subtle.digest("SHA-256", Buffer.from(form.get("code_verifier")));
  assert.equal(base64(digest), query.get("code_challenge"));

  const session = await c.json("auth/session");
  assert.equal(session.authenticated, true);
  assert.equal(session.sso_auto, false);
  assert.deepEqual(session.user, { sub: "u1", username: "ada", email: "ada@example.org", role: "operator",
    permissions: ["admin:read", "admin:operate"] });
  assert.equal((await c.send("admin/overview")).status, 200);
  // Only a hash of the cookie is stored.
  assert.ok(!c.sessions().includes("session:" + c.jar.get("blasto_session")));
});

test("callback rejects forged state, refusals and invalid ID tokens", async () => {
  const c = client();
  assert.equal((await c.callback({ code: "test-code", state: "x" })).status, 400);
  await c.start();
  assert.equal((await c.callback({ code: "test-code", state: "x" })).status, 400);
  const { query } = await c.start();
  const refused = await c.callback({ error: "access_denied", state: query.get("state") });
  assert.equal(refused.status, 403);
  assert.match(refused.headers.get("content-type"), /^text\/html/);
  assert.equal(c.count("/token"), 0);
  for (const claims of [{ nonce: "other" }, { aud: "vibe" }, { iss: "https://other.example" },
    { exp: seconds() - 60 }, { sid: undefined }]) {
    c.core.idToken = claims;
    assert.equal((await c.login()).status, 400, JSON.stringify(claims));
  }
  c.core.idToken = {};
  c.core.user = { active: false };
  assert.equal((await c.login()).status, 401);
  assert.equal(c.sessions().length, 0);
});

test("only Core operators get in, by browser or password", async () => {
  const c = client();
  const base = c.core.user;
  const password = { body: { username: "ada", password: "test password" } };
  for (const user of [
    { core_role: "admin", app_role: "none", permissions: [] },
    { core_role: "member", app_role: undefined, permissions: ["core:read"] },
    { core_role: "viewer", app_role: "viewer", permissions: "admin:read" },
  ]) {
    c.core.user = { ...base, ...user };
    const page = await c.login();
    assert.equal(page.status, 403);
    const html = await page.text();
    assert.ok(html.includes(denied));
    assert.match(html, /class="auth-error" role="alert" aria-live="assertive"/);
    assert.match(html, /background: #b91c1c/);
    assert.ok(html.includes(en.loginFailed));
    assert.ok(html.includes(issuer + "/logout?post_logout_redirect_uri=" + encodeURIComponent(origin + "/")));
    const response = await c.send("auth/login", password);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, denied);
    assert.ok(!c.jar.has("blasto_session"));
  }
  assert.equal(c.sessions().length, 0);
  assert.equal((await c.send("admin/overview")).status, 401);
  for (const user of [
    { core_role: "owner", app_role: undefined, permissions: [] },
    { app_role: "admin", permissions: [] },
    { app_role: "operator", permissions: [] },
    { app_role: "none", permissions: ["admin:read"] },
  ]) {
    c.core.user = { ...base, ...user };
    assert.equal((await c.login()).status, 302);
  }
});

test("password login goes to Core, reports refusals and is limited", async (t) => {
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const c = client();
  const body = { username: "ada", password: "test password" };
  const response = await c.send("auth/login", { body });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).authenticated, true);
  const { form } = c.core.calls.find((call) => call.path === "/token");
  assert.deepEqual(["grant_type", "username", "password"].map((key) => form.get(key)),
    ["password", "ada", "test password"]);
  assert.equal((await c.send("admin/overview")).status, 200);
  assert.ok(!JSON.stringify([...c.map]).includes(body.password));

  assert.equal((await c.send("auth/login", { body, headers: { origin: "https://other.example" } })).status, 403);
  for (const [error, status, expected] of [["invalid_grant", 400, 401], ["invalid_client", 401, 503]]) {
    c.core.token = Response.json({ error }, { status });
    assert.equal((await c.send("auth/login", { body })).status, expected);
  }
  let last;
  for (let i = 0; i < 11; i++) {
    c.core.token = Response.json({ error: "invalid_grant" }, { status: 400 });
    last = (await c.send("auth/login", { body })).status;
  }
  assert.equal(last, 429);
});

test("Core is asked again after 15 seconds and a demotion ends the session", async (t) => {
  const advance = clock(t), c = client();
  await c.login();
  const asked = c.count("/introspect");
  await c.send("admin/overview");
  assert.equal(c.count("/introspect"), asked);

  advance(16000);
  assert.equal((await c.send("admin/overview")).status, 200);
  await c.send("admin/overview");
  assert.equal(c.count("/introspect"), asked + 1);

  advance(16000);
  c.core.down = true;
  const outage = await c.send("admin/overview");
  assert.equal(outage.status, 503);
  assert.equal((await outage.json()).error, "SSO_UNAVAILABLE");
  c.core.down = false;
  assert.equal((await c.send("admin/overview")).status, 200);

  advance(16000);
  c.core.user = { ...c.core.user, app_role: "none", permissions: [] };
  assert.equal((await c.send("admin/overview")).status, 401);
  assert.equal(c.sessions().length, 0);
  assert.equal((await c.json("auth/session")).authenticated, false);
});

test("back-channel logout needs a valid Core token and ends the session at once", async () => {
  const c = client();
  await c.login();
  const send = (body) => c.send("auth/sso/backchannel-logout", { body });
  const form = (logout_token) => new URLSearchParams({ logout_token });
  for (const token of [
    "invalid",
    await logoutToken({}, "JWT"),
    await logoutToken({}, "logout+jwt", otherKeys),
    await logoutToken({}, "logout+jwt", keys, "none"),
    await logoutToken({ iss: "https://other.example" }, "logout+jwt"),
    await logoutToken({ aud: "vibe" }, "logout+jwt"),
    await logoutToken({ events: {} }, "logout+jwt"),
    await logoutToken({ nonce: "n" }, "logout+jwt"),
  ])
    assert.equal((await send(form(token))).status, 400);
  assert.equal((await c.send("admin/overview")).status, 200);

  const asked = c.count("/introspect");
  const response = await send(form(await logoutToken({}, "logout+jwt")));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.ok(c.map.has("revoked_sid:core-sid"));
  assert.equal((await c.send("admin/overview")).status, 401);
  assert.equal(c.count("/introspect"), asked);
  // A sign-in that was already under way cannot revive the ended session.
  assert.equal((await c.login()).status, 401);
  assert.equal((await send({ logout_token: await logoutToken({}, "logout+jwt") })).status, 200);
});

test("signing out revokes the Core session and returns the global sign-out address", async () => {
  const c = client();
  await c.login();
  const old = c.jar.get("blasto_session");
  const result = await c.json("auth/logout", { body: {} });
  assert.equal(result.ok, true);
  assert.equal(result.logout_url,
    issuer + "/logout?post_logout_redirect_uri=" + encodeURIComponent(origin + "/"));
  assert.equal(c.core.calls.find((call) => call.path === "/revoke").form.get("token"), "core-sid");
  assert.ok(!c.jar.has("blasto_session"));
  c.jar.set("blasto_session", old);
  assert.equal((await c.send("admin/overview")).status, 401);

  await c.login();
  c.core.down = true;
  assert.equal((await c.send("auth/logout", { body: {} })).status, 200);
  assert.equal(c.sessions().length, 0);
});

test("Core sign-in turns off local owner accounts and rejects unsafe addresses", async () => {
  const c = client(), id = "a".repeat(64);
  c.map.set("owner", { generation: "test" });
  c.map.set("session:" + id, { generation: "test", until: Date.now() + 60000 });
  c.jar.set("blasto_session", id);
  assert.equal((await c.send("admin/overview")).status, 401);
  const setup = { body: { username: "owner", password: "test password" } };
  for (const path of ["auth/setup", "auth/totp/setup", "auth/totp/disable"])
    assert.equal((await c.send(path, setup)).status, 409);
  for (const CORE_SSO_URL of ["http://core.example", "invalid"])
    assert.equal((await client({ CORE_SSO_URL }).send("auth/sso/login")).status, 503);
});

test("without CORE_SSO_URL the local owner account works as before", async () => {
  const c = client({ CORE_SSO_URL: undefined });
  const before = await c.json("auth/session");
  assert.equal(before.setup_required, true);
  assert.equal(before.sso_enabled, false);
  assert.equal((await c.send("auth/sso/login")).status, 401);
  assert.equal((await c.send("auth/setup", { body: { username: "owner", password: "test password" } })).status, 200);
  assert.equal((await c.send("admin/overview")).status, 200);
  const result = await c.json("auth/logout", { body: {} });
  assert.equal(result.authenticated, false);
  assert.equal("logout_url" in result, false);
  assert.equal(c.core.calls.length, 0);
});

test("without a service binding Core is reached over fetch", async (t) => {
  const c = client({ CORE: undefined });
  t.mock.method(globalThis, "fetch", (url, init) => c.core.fetch(new Request(url, init)));
  assert.equal((await c.login()).status, 302);
  assert.equal((await c.send("admin/overview")).status, 200);
});

test("dashboard offers Core sign-in and follows the global sign-out address", async () => {
  const visited = [], elements = {};
  const document = { documentElement: {}, querySelector: (id) => (elements[id] ??= {}) };
  const logout_url = issuer + "/logout";
  let session = { authenticated: false, sso_enabled: true, sso_auto: false, sso_login_url: "/api/auth/sso/login" };
  const data = {
    "auth/logout": { logout_url },
    "admin/tenants": { tenants: [] },
    "admin/licenses": { licenses: [] },
    "admin/outbox": { outbox: [] },
  };
  const click = (act) => document.onclick({ target: { closest: () => ({ dataset: { act } }) } });
  const open = (lang) => runInNewContext(pageScript(renderHtml(lang, true)), {
    BlastoUI: blastoUi(),
    document,
    navigator: {},
    location: { assign: (url) => visited.push(url), reload: () => visited.push("reload") },
    fetch: async (url) => ({
      ok: true,
      json: async () => url === "/api/auth/session?view=dashboard" ? session : data[url.slice(5)] ?? {},
    }),
  });
  for (const [lang, catalog] of [["es", es], ["en", en]]) {
    await open(lang);
    assert.ok(elements["#root"].innerHTML.includes(catalog.ssoLogin));
    assert.ok(elements["#root"].innerHTML.includes('id="login-error"'));
    assert.ok(elements["#root"].innerHTML.includes('role="alert"'));
    assert.ok(elements["#root"].innerHTML.includes('aria-live="assertive"'));
    assert.ok(!elements["#root"].innerHTML.includes('type="password"'));
  }
  session = { authenticated: true, sso_enabled: true, sso_auto: false, user: { username: "ada" } };
  await open("en");
  assert.ok(!elements["#root"].innerHTML.includes(en.ssoLogin));
  session = { authenticated: false, sso_enabled: true, sso_auto: false, sso_login_url: "/api/auth/sso/login" };
  await open("en");
  await click("sso");
  session = { ...session, authenticated: true, user: { username: "<ada>" } };
  await open("en");
  await click("tab:4");
  assert.ok(elements["#root"].innerHTML.includes("Signed in as &lt;ada&gt;"));
  assert.ok(!elements["#root"].innerHTML.includes(en.configure));
  await click("logout");
  assert.deepEqual(visited, ["/api/auth/sso/login", logout_url]);
});

test("the theme follows the Core profile and falls back when Core does not offer it", async () => {
  const c = client();
  const save = (theme_preference) => c.send("profile/theme", { method: "PUT", body: { theme_preference } });
  assert.equal((await c.send("profile/theme")).status, 401);
  c.core.user.theme_preference = "dark";
  await c.login();
  assert.equal((await c.json("auth/session")).user.theme_preference, "dark");
  let result = await (await save("light")).json();
  assert.deepEqual([result.theme_preference, result.synced], ["light", false]);
  c.core.profile = { theme_preference: "system" };
  result = await c.json("profile/theme");
  assert.deepEqual([result.theme_preference, result.synced], ["system", true]);
  result = await (await save("light")).json();
  assert.deepEqual([result.theme_preference, result.synced], ["light", true]);
  assert.equal(c.core.profile.theme_preference, "light");
  assert.equal((await c.json("auth/session")).user.theme_preference, "light");
  const count = c.count("/api/profile/theme");
  for (const value of ["sepia", null, undefined]) assert.equal((await save(value)).status, 400);
  assert.equal(c.count("/api/profile/theme"), count);
});

test("dashboard lists come only with a session that Core still confirms", async () => {
  const c = client();
  const path = "auth/session?view=dashboard";
  assert.ok(!("dashboard" in await c.json(path)));
  await c.login();
  assert.deepEqual((await c.json(path)).dashboard.licenses, []);
  assert.ok(!("dashboard" in await c.json("auth/session")));
  const [key] = c.sessions();
  // Core confirms a session again after 15 seconds. An operator who lost access gets no lists.
  c.map.set(key, { ...c.map.get(key), checked_at: 0 });
  c.core.user = { ...c.core.user, active: false };
  const ended = await c.json(path);
  assert.deepEqual([ended.authenticated, "dashboard" in ended], [false, false]);
});

test("the sign-in error page allows exactly its own scripts", async () => {
  const c = client();
  const response = await c.callback({ code: "x", state: "y" });
  const html = await response.text();
  const scripts = [...html.matchAll(/<script(?: data-blasto-ui)?>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  assert.equal(scripts.length, 3);
  const hashes = await Promise.all(scripts.map(async (code) =>
    Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.from(code))).toString("base64")));
  const csp = response.headers.get("Content-Security-Policy");
  for (const hash of hashes) assert.ok(csp.includes("'sha256-" + hash + "'"));
  assert.match(html, /class="blasto-topbar"/);
  assert.match(html, /aria-haspopup="menu"/);
  assert.equal(html.match(/class="blasto-app-item"/g).length, 12, "six apps in the menu and in the mobile sheet");
  assert.doesNotMatch(html, /class="blasto-topbar-account"/);
});

test("a signed-in browser loads the app and never starts silent Core sign-in", async () => {
  const c = client();
  await c.login();
  const page = await c.page();
  assert.equal(page.status, 204);
  assert.equal((await c.json("auth/session")).authenticated, true);
  const html = await dispatch(new Request(origin + "/", {
    headers: { cookie: "blasto_session=" + c.jar.get("blasto_session") },
  }), () => c.page(), { CORE_SSO_URL: issuer });
  assert.equal(html.status, 200);
  assert.equal(html.headers.get("location"), null);
  const body = await html.text();
  assert.match(body, /<div id="root"><main class="page-loading">/);
});

const holdHeader = (response) =>
  response.headers.getSetCookie().find((header) => header.startsWith("blasto_sso_hold="));
const stateOf = (response) => new URL(response.headers.get("location")).searchParams.get("state");

test("the cooldown starts only after a silent check returns signed out and lasts 90 seconds", async () => {
  for (const error of ["login_required", "interaction_required", "consent_required"])
    for (const path of ["/", "auth/sso/login?auto=1"]) {
      const c = client();
      const first = await c.send(path);
      assert.equal(first.status, 302);
      const silent = new URL(first.headers.get("location"));
      assert.equal(silent.origin + silent.pathname, issuer + "/authorize");
      assert.equal(silent.searchParams.get("prompt"), "none");
      // Nothing is held while Core is still answering.
      assert.equal(holdHeader(first), undefined);
      assert.ok(!c.jar.has("blasto_sso_hold") && c.jar.has("blasto_sso_state"));
      assert.equal((await c.json("auth/session")).sso_auto, true);

      const missed = await c.callback({ error, state: silent.searchParams.get("state") });
      assert.equal(missed.status, 302);
      assert.equal(missed.headers.get("location"), "/");
      assert.match(holdHeader(missed), /^blasto_sso_hold=1; .*Max-Age=90; Secure$/);
      assert.equal(c.sessions().length, 0);
      assert.equal(c.count("/token"), 0);

      // The sign-in card shows without another check until the cooldown ends.
      assert.equal((await c.page()).status, 204);
      assert.equal((await c.json("auth/session")).sso_auto, false);
      assert.equal((await c.page()).status, 204);
      c.jar.delete("blasto_sso_hold");
      assert.equal((await c.page()).status, 302);
    }
});

test("every successful sign-in clears the cooldown", async () => {
  const cleared = /^blasto_sso_hold=; .*Max-Age=0; Secure$/;
  const c = client();
  const signIns = [
    async () => c.callback({ code: "test-code", state: (await c.start()).query.get("state") }),
    async () => {
      const silent = await c.send("auth/sso/login?auto=1");
      c.setNonce(silent);
      return c.callback({ code: "test-code", state: stateOf(silent) });
    },
    () => c.send("auth/login", { body: { username: "ada", password: "test password" } }),
  ];
  for (const signIn of signIns) {
    c.jar.clear();
    c.jar.set("blasto_sso_hold", "1");
    const response = await signIn();
    assert.ok(response.status < 400);
    assert.match(holdHeader(response), cleared);
    assert.ok(c.jar.has("blasto_session") && !c.jar.has("blasto_sso_hold"));
  }
  // Starting sign-in by hand also ends the cooldown.
  c.jar.set("blasto_sso_hold", "1");
  assert.match(holdHeader((await c.start()).response), cleared);
});

test("sign-out, refusals, outages and forged answers do not start a cooldown", async () => {
  const c = client();
  await c.login();
  const out = await c.send("auth/logout", { body: {} });
  assert.equal(holdHeader(out), undefined);
  // Core has ended its session, so the next silent check reports signed out and shows the card.
  const again = await dispatch(new Request(origin + "/"), () => c.page(), { CORE_SSO_URL: issuer });
  assert.equal(again.status, 302);
  assert.equal(new URL(again.headers.get("location")).searchParams.get("prompt"), "none");

  const denied = await c.callback({ error: "access_denied", state: stateOf(again) });
  assert.equal(denied.status, 403);
  assert.equal(holdHeader(denied), undefined);
  const silent = await c.page();
  c.setNonce(silent);
  c.core.down = true;
  const outage = await c.callback({ code: "test-code", state: stateOf(silent) });
  assert.equal(outage.status, 503);
  assert.equal(holdHeader(outage), undefined);
  c.core.down = false;
  const forged = await c.callback({ code: "test-code", state: "x" });
  assert.equal(forged.status, 400);
  assert.equal(holdHeader(forged), undefined);
});

test("two tabs that check at the same time both reach the result", async () => {
  const c = client();
  const [first, second] = [await c.page(), await c.page()];
  assert.equal(stateOf(first), stateOf(second));
  c.setNonce(first);
  assert.equal((await c.callback({ code: "a", state: stateOf(first) })).headers.get("location"), "/");
  const late = await c.callback({ code: "b", state: stateOf(second) });
  assert.equal(late.status, 302);
  assert.equal(late.headers.get("location"), "/");
  assert.equal(c.sessions().length, 1);

  const signedOut = client();
  const tabs = [await signedOut.page(), await signedOut.page()];
  for (const tab of tabs) {
    const missed = await signedOut.callback({ error: "login_required", state: stateOf(tab) });
    assert.equal(missed.headers.get("location"), "/");
    assert.match(holdHeader(missed), /Max-Age=90/);
  }
  // Sign-in started by hand never reuses the state of a silent check.
  const manual = client();
  const auto = await manual.page();
  assert.notEqual((await manual.start()).query.get("state"), stateOf(auto));
});
