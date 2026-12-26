import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { AdminDO, dispatch } = await import("../src/index.ts");
const { verifyTurnstile, turnstileEnforced, turnstileSiteKey } = await import("../src/turnstile.ts");

const origin = "https://admin.blasto.dev";
const user = { username: "owner", password: "test password" };
const keys = {
  TURNSTILE_SITE_KEY: "site-test",
  TURNSTILE_SECRET_KEY: "secret-test",
  ADMIN_PUBLIC_URL: origin,
};
const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
const exported = async (format, key) => Buffer.from(await crypto.subtle.exportKey(format, key)).toString("base64");
const installerEnv = {
  LICENSE_ED25519_PRIVATE_KEY: await exported("pkcs8", pair.privateKey),
  LICENSE_ED25519_PUBLIC_KEY: await exported("spki", pair.publicKey),
  EMAIL_FROM: "admin@blasto.dev",
  EMAIL: { send: async () => {} },
  BUCKET: { get: async () => null },
};

function client(env = {}) {
  const map = new Map();
  const storage = {
    transactionSync: (fn) => fn(),
    kv: {
      get: (k) => structuredClone(map.get(k)),
      put: (k, v) => map.set(k, structuredClone(v)),
      delete: (k) => map.delete(k),
      list: ({ prefix }) => structuredClone([...map].filter(([k]) => k.startsWith(prefix)).reverse()),
    },
  };
  let pending = Promise.resolve();
  const app = new AdminDO({
    storage,
    blockConcurrencyWhile(fn) {
      const result = pending.then(fn);
      pending = result.then(() => {}, () => {});
      return result;
    },
  }, { BLASTO_INVITE_SERVICE_SECRET: "test-only", ADMIN_PUBLIC_URL: origin, ...env });
  async function api(path, body, status = 200, headers = {}) {
    const res = await app.fetch(new Request(origin + "/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }));
    const data = await res.json();
    assert.equal(res.status, status, path + " " + JSON.stringify(data));
    return data;
  }
  return { api, fetch: (request) => app.fetch(request) };
}

function mockSiteverify(t, reply) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), body: String(init?.body ?? "") });
    if (String(url) !== "https://challenges.cloudflare.com/turnstile/v0/siteverify")
      throw new Error("unexpected fetch " + url);
    return Response.json(typeof reply === "function" ? reply(init) : reply);
  });
  return calls;
}

test("Turnstile stays off unless both keys or TURNSTILE_REQUIRED are set", () => {
  assert.equal(turnstileEnforced({}), false);
  assert.equal(turnstileSiteKey({}), "");
  assert.equal(turnstileEnforced({ TURNSTILE_SITE_KEY: "site-test" }), true);
  assert.equal(turnstileEnforced(keys), true);
  assert.equal(turnstileEnforced({ TURNSTILE_REQUIRED: "true" }), true);
});

test("disabled Turnstile leaves login, setup and HTML forms unchanged", async () => {
  const { api } = client();
  await api("auth/setup", user);
  await api("auth/login", { ...user, password: "incorrect" }, 401);
  const page = await dispatch(new Request(origin + "/"));
  const html = await page.text();
  assert.match(html, /const turnstileSiteKey = "";/);
  assert.doesNotMatch(html, /challenges\.cloudflare\.com/);
  assert.doesNotMatch(page.headers.get("Content-Security-Policy"), /challenges\.cloudflare\.com/);
  const device = await dispatch(new Request(origin + "/device?code=ABCD-EFGH"));
  const deviceHtml = await device.text();
  assert.doesNotMatch(deviceHtml, /class="cf-turnstile"|challenges\.cloudflare\.com/);
  assert.doesNotMatch(device.headers.get("Content-Security-Policy"), /challenges\.cloudflare\.com/);
});

test("enabled Turnstile accepts a valid token and rejects missing or invalid ones", async (t) => {
  const calls = mockSiteverify(t, {
    success: true, hostname: "admin.blasto.dev", action: "setup",
  });
  const setup = client(keys);
  await setup.api("auth/setup", user, 400);
  assert.equal((await setup.api("auth/setup", user, 400)).error, "TURNSTILE_REQUIRED");
  await setup.api("auth/setup", { ...user, "cf-turnstile-response": "ok-token" });
  assert.equal(calls.length, 1);
  assert.match(calls[0].body, /secret=secret-test/);
  assert.match(calls[0].body, /response=ok-token/);

  await setup.api("auth/login", user, 400);
  mockSiteverify(t, { success: false, hostname: "admin.blasto.dev", action: "login" });
  assert.equal((await setup.api("auth/login", { ...user, "cf-turnstile-response": "bad" }, 403)).error, "TURNSTILE_FAILED");
  mockSiteverify(t, { success: true, hostname: "evil.example", action: "login" });
  assert.equal((await setup.api("auth/login", { ...user, "cf-turnstile-response": "ok" }, 403)).error, "TURNSTILE_FAILED");
  mockSiteverify(t, { success: true, hostname: "admin.blasto.dev", action: "setup" });
  assert.equal((await setup.api("auth/login", { ...user, "cf-turnstile-response": "ok" }, 403)).error, "TURNSTILE_FAILED");
  mockSiteverify(t, { success: true, hostname: "admin.blasto.dev", action: "login" });
  await setup.api("auth/login", { ...user, "cf-turnstile-response": "ok" });
});

test("partial Turnstile config fails closed", async () => {
  for (const env of [
    { TURNSTILE_SITE_KEY: "site-test" },
    { TURNSTILE_SECRET_KEY: "secret-test" },
    { TURNSTILE_REQUIRED: "true" },
    { TURNSTILE_REQUIRED: "true", TURNSTILE_SITE_KEY: "site-test" },
  ]) {
    const { api } = client(env);
    assert.equal((await api("auth/setup", user, 403)).error, "TURNSTILE_MISCONFIGURED");
  }
});

test("enabled Turnstile protects device email actions and leaves installer polling alone", async (t) => {
  mockSiteverify(t, (init) => {
    const action = String(init.body).includes("device_approve") ? "device_approve" : "device_code";
    return { success: true, hostname: "admin.blasto.dev", action };
  });
  const admin = client({ ...keys, ...installerEnv });
  mockSiteverify(t, { success: true, hostname: "admin.blasto.dev", action: "setup" });
  await admin.api("auth/setup", { ...user, "cf-turnstile-response": "setup" });
  const started = await admin.api("v1/installer/device", { client: "stack-installer" });
  const user_code = started.data.user_code;
  assert.equal((await admin.api("v1/installer/device/code", { user_code, email: "owner@example.com" }, 400)).error, "TURNSTILE_REQUIRED");
  mockSiteverify(t, { success: true, hostname: "admin.blasto.dev", action: "device_code" });
  await admin.api("v1/installer/device/code", {
    user_code, email: "owner@example.com", "cf-turnstile-response": "mail-token",
  });
  assert.equal((await admin.api("v1/installer/device/approve", { user_code, code: "00000000" }, 400)).error, "TURNSTILE_REQUIRED");
  mockSiteverify(t, { success: false });
  assert.equal((await admin.api("v1/installer/device/approve", {
    user_code, code: "00000000", "cf-turnstile-response": "bad",
  }, 403)).error, "TURNSTILE_FAILED");
  await admin.api("v1/installer/device/token", { device_code: started.data.device_code }, 400);
});

test("server-to-server signup APIs ignore Turnstile", async (t) => {
  mockSiteverify(t, () => {
    throw new Error("signup must not call Turnstile");
  });
  const { api, fetch } = client(keys);
  await api("waitlist", { name: "Visitor", email: "visitor@example.com" });
  await api("invites/validate", { code: "BLASTO-TEST-CODE" }, 404);
  const redeem = await fetch(new Request(origin + "/api/invites/redeem", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Blasto-Service-Secret": "test-only",
    },
    body: JSON.stringify({ code: "BLASTO-TEST-CODE", email: "visitor@example.com" }),
  }));
  assert.equal(redeem.status, 404);
  assert.equal((await redeem.json()).error, "INVITE_INVALID");
});

test("enabled pages load the widget, token field and Turnstile CSP", async () => {
  const page = await dispatch(new Request(origin + "/"), async () => new Response("no"), keys);
  const html = await page.text();
  assert.match(html, /https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/);
  assert.match(html, /site-test/);
  assert.match(pageScript(html), /cf-turnstile/);
  const csp = page.headers.get("Content-Security-Policy");
  assert.match(csp, /script-src 'self' 'unsafe-inline' https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com/);
  assert.match(csp, /connect-src 'self' https:\/\/challenges\.cloudflare\.com/);
  const device = await dispatch(new Request(origin + "/device?code=ABCD-EFGH"), async () => new Response("no"), keys);
  const deviceHtml = await device.text();
  assert.match(deviceHtml, /data-action="device_code"/);
  assert.match(deviceHtml, /data-action="device_approve"/);
  assert.match(deviceHtml, /data-sitekey="site-test"/);
});

test("verifyTurnstile is a no-op when Turnstile is disabled", async () => {
  await verifyTurnstile(undefined, {}, "unknown", "login", "admin.blasto.dev");
});
