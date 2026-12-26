import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { AdminDO, dispatch } = await import("../src/index.ts");
const { catalogs: { en, es } } = await import("../src/i18n.ts");
const origin = "https://admin.blasto.dev";
const customer = "owner@example.com";
const minute = 60000;
const real = Date.now;
const apps = ["admin", "core", "core-safety", "vibe", "bots", "pulse", "command-center"];
const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
const exported = async (format, key) => Buffer.from(await crypto.subtle.exportKey(format, key)).toString("base64");
const keys = {
  LICENSE_ED25519_PRIVATE_KEY: await exported("pkcs8", pair.privateKey),
  LICENSE_ED25519_PUBLIC_KEY: await exported("spki", pair.publicKey),
};
const archive = (id) => Buffer.from("package of " + id);
const description = {
  version: "1.0.0",
  packages: Object.fromEntries(apps.map((id) => [id, {
    file: `blasto-${id}-1.0.0.tgz`, sha256: createHash("sha256").update(archive(id)).digest("hex"),
  }])),
  images: Object.fromEntries(apps.map((id) => [id, `registry.example/${id}:1.0.0`])),
};

/** An Admin with a signed-in owner. Storage lists keys in order, like the real one. */
async function service(t, overrides = {}) {
  // Start on the hour, so that no fixed rate limit window ends during a test.
  let skew = 60 * minute - real() % (60 * minute);
  Date.now = () => real() + skew;
  t.after(() => { Date.now = real; });
  const map = new Map(), sent = [], tasks = [];
  const files = new Map([["installer/release.json", Buffer.from(JSON.stringify(description))],
    ...apps.map((id) => [`installer/blasto-${id}-1.0.0.tgz`, archive(id)])]);
  const kv = {
    get: (key) => structuredClone(map.get(key)),
    put: (key, value) => map.set(key, structuredClone(value)),
    delete: (key) => map.delete(key),
    list({ prefix, reverse, limit }) {
      const rows = [...map].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a < b ? -1 : 1);
      return structuredClone((reverse ? rows.reverse() : rows).slice(0, limit));
    },
  };
  let gate = Promise.resolve();
  const app = new AdminDO({
    storage: { kv, transactionSync: (fn) => fn() },
    waitUntil: (task) => tasks.push(task),
    blockConcurrencyWhile(fn) {
      const result = gate.then(fn);
      gate = result.then(() => {}, () => {});
      return result;
    },
  }, {
    ...keys, ADMIN_PUBLIC_URL: origin, EMAIL_FROM: "admin@blasto.dev",
    EMAIL: { send: async (message) => { sent.push(message); } },
    BUCKET: { get: async (key) => files.has(key) ? new Response(files.get(key)) : null },
    ...overrides,
  });
  const fetch = (path, { headers, body, ...init } = {}) => app.fetch(new Request(origin + "/api/" + path, {
    method: body ? "POST" : "GET", ...init,
    headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  }));
  async function call(path, body, status = 200, headers) {
    const response = await fetch("v1/installer/" + path, { body, headers });
    const result = await response.json();
    assert.equal(response.status, status, path + " " + JSON.stringify(result));
    assert.equal(result.ok, status === 200);
    return status === 200 ? result.data : result.error;
  }
  const session = await fetch("auth/setup", { body: { username: "owner", password: "test password" } });
  const cookie = session.headers.get("set-cookie").split(";")[0];
  return {
    app, call, fetch, files, map, sent,
    pass: (ms) => { skew += ms; },
    settled: () => Promise.all(tasks),
    async owner(path, body) {
      const response = await fetch("admin/" + path, { body, headers: { cookie } });
      assert.equal(response.status, 200, path);
      return response.json();
    },
    start: (language = "en") => call("device", { client: "stack-installer", language }),
    async mailed(user_code, email = customer) {
      await call("device/code", { user_code, email });
      await Promise.all(tasks);
      return sent.at(-1)?.text.match(/\d{4} \d{4}/)[0];
    },
    async signIn(email = customer) {
      const { device_code, user_code } = await this.start();
      await call("device/approve", { user_code, code: await this.mailed(user_code, email) });
      return (await call("device/token", { device_code })).access_token;
    },
    grant: (token, status, target = "cloudflare") =>
      call("grant?target=" + target, undefined, status, { Authorization: "Bearer " + token }),
  };
}

test("installer sign-in ends in a license and working downloads", async (t) => {
  const admin = await service(t);
  const { license_key } = await admin.owner("licenses", { email: customer, plan: "pro" });
  const device = await admin.start("es");
  assert.match(device.user_code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(device.verification_uri_complete, `${origin}/device?code=${device.user_code}&lang=es`);
  const { device_code, user_code } = device;
  assert.equal(await admin.call("device/token", { device_code }, 400), "authorization_pending");
  assert.equal(await admin.call("device/token", { device_code }, 400), "slow_down");
  admin.pass(5000);
  assert.equal(await admin.call("device/token", { device_code }, 400), "authorization_pending");

  const code = await admin.mailed(user_code, customer.toUpperCase());
  assert.equal(admin.sent[0].to, customer);
  assert.ok(!admin.sent[0].subject.includes(code));
  const wrong = code === "0000 0000" ? "1111 1111" : "0000 0000";
  assert.equal(await admin.call("device/approve", { user_code, code: wrong }, 400), "INSTALLER_CODE_INVALID");
  await admin.call("device/approve", { user_code: user_code.toLowerCase(), code });
  assert.equal(await admin.call("device/approve", { user_code, code }, 410), "INSTALLER_LINK_INVALID");
  assert.ok((await admin.owner("audit")).audit.some(({ action }) => action === "installer.approve"));

  admin.pass(5000);
  const { access_token, account, expires_in } = await admin.call("device/token", { device_code });
  assert.equal(account.email, customer);
  assert.equal(expires_in, 7200);
  assert.equal(await admin.call("device/token", { device_code }, 400), "expired_token");
  const stored = JSON.stringify([...admin.map]);
  for (const secret of [device_code, access_token, code, code.replace(" ", "")]) assert.ok(!stored.includes(secret));

  const { license, release } = await admin.grant(access_token);
  assert.equal(license.key, license_key);
  assert.equal(license.public_key, keys.LICENSE_ED25519_PUBLIC_KEY);
  assert.equal(license.server, origin);
  assert.equal(release.version, "1.0.0");
  assert.equal(release.images, undefined);
  assert.deepEqual(Object.keys(release.packages).sort(), [...apps].sort());
  for (const id of apps) {
    const { url, sha256 } = release.packages[id];
    const response = await admin.app.fetch(new Request(url));
    assert.equal(response.status, 200);
    assert.equal(createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex"), sha256);
  }
  const { url } = release.packages.core;
  for (const changed of [url.replace("-core-", "-pulse-"), url.replace(/expires=\d/, "expires=9"), url.split("&")[0]])
    assert.equal((await admin.app.fetch(new Request(changed))).status, 403);
  const { release: server } = await admin.grant(access_token, 200, "on-premise");
  assert.deepEqual(server.images, description.images);
  assert.equal(server.packages, undefined);

  admin.pass(61 * minute);
  assert.equal((await admin.app.fetch(new Request(url))).status, 403);
  await admin.grant(access_token);
  admin.pass(60 * minute);
  assert.equal(await admin.grant(access_token, 401), "Sign in required");
  assert.equal(await admin.grant("0".repeat(64), 401), "Sign in required");
});

test("installer answers do not reveal accounts and explain missing plans", async (t) => {
  const admin = await service(t);
  const { user_code } = await admin.start();
  const unknown = await admin.call("device/code", { user_code, email: "nobody@example.com" });
  await admin.settled();
  assert.equal(admin.sent.length, 0);
  assert.equal(await admin.call("device/approve", { user_code, code: "12345678" }, 400), "INSTALLER_CODE_INVALID");
  await admin.owner("tenants", { email: customer });
  assert.deepEqual(await admin.call("device/code", { user_code, email: customer }), unknown);
  assert.equal(await admin.grant(await admin.signIn(), 403), "no_license");

  await admin.owner("licenses", { email: customer, plan: "pro", entitlements: { products: ["pulse"] } });
  const token = await admin.signIn();
  assert.equal(await admin.grant(token, 403), "plan_incomplete");
  const { license } = await admin.owner("licenses", { email: customer, plan: "trial" });
  assert.equal((await admin.grant(token)).license.key, license.license_key);
  await admin.owner(`licenses/${license.id}/status`, { status: "revoked" });
  assert.equal(await admin.grant(token, 403), "plan_incomplete");

  const visitor = "visitor@example.com";
  await admin.fetch("v1/waitlist", { body: { name: "Visitor", email: visitor } });
  await admin.settled();
  assert.equal(await admin.grant(await admin.signIn(visitor), 403), "access_pending");
});

test("an installed copy gets the current release with its own license", async (t) => {
  const admin = await service(t);
  const { license, license_key } = await admin.owner("licenses", { email: customer, plan: "pro" });
  const updates = (body, status) => admin.call("updates", { license_key, target: "cloudflare", ...body }, status);
  const { release, ...rest } = await updates();
  assert.deepEqual(rest, {});
  assert.equal(release.version, "1.0.0");
  assert.equal(release.signed, undefined);
  assert.deepEqual(Object.keys(release.packages).sort(), [...apps].sort());
  assert.equal((await admin.app.fetch(new Request(release.packages["core-safety"].url))).status, 200);
  assert.deepEqual((await updates({ target: "on-premise" })).release, { version: "1.0.0", images: description.images });

  // Admin passes the signature on as it was published, and nothing else from the description.
  const signed = { statement: "{\"version\":\"1.1.0\"}", signature: "c2lnbmF0dXJl" };
  admin.files.set("installer/release.json",
    Buffer.from(JSON.stringify({ ...description, version: "1.1.0", signed: { ...signed, note: "x" }, note: "x" })));
  assert.deepEqual((await updates({ target: "on-premise" })).release, { version: "1.1.0", signed, images: description.images });
  assert.deepEqual((await admin.grant(await admin.signIn())).release.signed, signed);

  assert.equal(await updates({ target: "other" }, 400), "Expected cloudflare, on-premise");
  assert.equal(await updates({ license_key: "" }, 400), "Invalid text or missing required field");
  for (const key of ["wrong", license_key.slice(0, -2) + (license_key.endsWith("AA") ? "BB" : "AA")])
    assert.equal(await updates({ license_key: key }, 403), "no_license");
  const small = await admin.owner("licenses", { email: customer, plan: "pro", entitlements: { products: ["pulse"] } });
  assert.equal(await updates({ license_key: small.license_key }, 403), "plan_incomplete");
  await admin.owner(`licenses/${license.id}/status`, { status: "revoked" });
  assert.equal(await updates({}, 403), "no_license");
  let last;
  for (let i = 0; i < 40 && last?.status !== 429; i++)
    last = await admin.fetch("v1/installer/updates", { body: { license_key: "wrong", target: "cloudflare" } });
  assert.equal(last.status, 429);
});

test("installer codes are limited, replaceable and expire", async (t) => {
  const admin = await service(t);
  await admin.owner("licenses", { email: customer, plan: "pro" });
  const { user_code } = await admin.start();
  const first = await admin.mailed(user_code);
  const wrong = first === "0000 0000" ? "1111 1111" : "0000 0000";
  const refused = (code) => admin.call("device/approve", { user_code, code }, 400);
  for (let i = 0; i < 5; i++) assert.equal(await refused(wrong), "INSTALLER_CODE_INVALID");
  assert.equal(await refused(first), "INSTALLER_CODE_INVALID");
  const second = await admin.mailed(user_code);
  if (second !== first) await refused(first);
  admin.pass(11 * minute);
  assert.equal(await refused(second), "INSTALLER_CODE_INVALID");
  await admin.call("device/approve", { user_code, code: await admin.mailed(user_code) });

  const other = await admin.start();
  for (let i = 0; i < 2; i++) await admin.mailed(other.user_code);
  assert.equal(await admin.call("device/code", { user_code: other.user_code, email: customer }, 429), "RATE_LIMITED");
});

test("declined and expired installer sign-ins stop and leave nothing behind", async (t) => {
  const admin = await service(t);
  const { user_code, device_code } = await admin.start();
  await admin.call("device/decline", { user_code });
  assert.equal(await admin.call("device/token", { device_code }, 400), "access_denied");
  const old = await admin.start();
  admin.pass(16 * minute);
  assert.equal(await admin.call("device/token", { device_code: old.device_code }, 400), "expired_token");
  assert.equal(await admin.call("device/decline", { user_code: old.user_code }, 410), "INSTALLER_LINK_INVALID");
  await admin.start();
  const left = [...admin.map.keys()].filter((key) => key.startsWith("device"));
  assert.equal(left.length, 3, left.join());
  await admin.call("device", { client: "other" }, 400);
  await admin.call("device", { client: "stack-installer" }, 403, { Origin: "https://example.com" });
});

test("installer codes never reach the outbox when delivery fails", async (t) => {
  let code;
  const admin = await service(t, { EMAIL: { async send({ text }) {
    code = text.match(/\d{4} \d{4}/)[0];
    throw Error("unavailable");
  } } });
  await admin.owner("licenses", { email: customer, plan: "pro" });
  const { user_code } = await admin.start();
  await admin.call("device/code", { user_code, email: customer });
  await admin.settled();
  const { outbox: [record] } = await admin.owner("outbox");
  assert.equal(record.status, "failed");
  assert.equal(record.to, customer);
  assert.ok(code && !JSON.stringify(record).includes(code));
  assert.ok(record.text.includes(en["installer.mailRecord"]));
});

test("installer sign-in needs email, signing keys, storage and a complete release", async (t) => {
  for (const missing of ["EMAIL", "EMAIL_FROM", "BUCKET", "LICENSE_ED25519_PUBLIC_KEY"]) {
    const admin = await service(t, { [missing]: undefined });
    assert.equal(await admin.call("device", { client: "stack-installer" }, 404), "INSTALLER_UNAVAILABLE");
  }
  const admin = await service(t);
  await admin.owner("licenses", { email: customer, plan: "pro" });
  const token = await admin.signIn();
  const without = (id) => JSON.stringify({ version: "1.0.0", ...Object.fromEntries(["packages", "images"].map((kind) =>
    [kind, { ...description[kind], [id]: undefined }])) });
  // core-safety is not a licensed product, but the installer cannot set up Core without it.
  for (const value of ["{", ...apps.map(without)]) {
    admin.files.set("installer/release.json", Buffer.from(value));
    for (const target of ["cloudflare", "on-premise"])
      assert.equal(await admin.grant(token, 503, target), "INSTALLER_RELEASE_UNAVAILABLE");
  }
  admin.files.delete("installer/release.json");
  assert.equal(await admin.grant(token, 503), "INSTALLER_RELEASE_UNAVAILABLE");
});

test("the device page signs in with the real service in the language of the installer", async (t) => {
  const admin = await service(t);
  await admin.owner("licenses", { email: customer, plan: "pro" });
  async function open(url) {
    const response = await dispatch(new Request(url));
    assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
    assert.match(response.headers.get("Content-Security-Policy"), /default-src 'none'/);
    const html = await response.text();
    const elements = {};
    const $ = (id) => elements[id] ??= {
      value: "", textContent: "", hidden: new RegExp(`id="${id}"[^>]*\\bhidden\\b`).test(html),
      focus() { this.focused = true; },
      scrollIntoView() { this.scrolled = true; },
    };
    await runInNewContext(pageScript(html), {
    BlastoUI: blastoUi(),
      document: { getElementById: $ },
      fetch: (path, init) => admin.app.fetch(new Request(origin + path, init)),
    });
    return { html, $ };
  }
  const submit = { preventDefault() {} };
  const { verification_uri_complete, device_code } = await admin.start("es");
  const { html, $ } = await open(verification_uri_complete);
  assert.match(html, /<html lang="es"/);
  assert.ok(html.includes(es["installer.warning"]));
  assert.match(html, /id="error"[^>]*class="auth-error"[^>]*role="alert"[^>]*aria-live="assertive"/);
  assert.match(html, /\.auth-error \{[^}]*background: #b91c1c/);
  assert.equal($("error").hidden, true);
  $("email").value = customer;
  await $("email-form").onsubmit(submit);
  assert.equal($("code-form").hidden, false);
  assert.equal($("address").textContent, customer);
  await admin.settled();
  assert.equal(admin.sent[0].subject, es["installer.mailSubject"]);
  $("code").value = "1";
  await $("code-form").onsubmit(submit);
  assert.equal($("error").hidden, false);
  assert.equal($("error-text").textContent, es.INSTALLER_CODE_INVALID);
  assert.equal($("error").focused, true);
  assert.equal($("connected").hidden, true);
  $("code").value = admin.sent[0].text.match(/\d{4} \d{4}/)[0];
  await $("code-form").onsubmit(submit);
  assert.equal($("connected").hidden, false);
  assert.equal($("active").hidden, true);
  assert.equal((await admin.call("device/token", { device_code })).account.email, customer);

  const second = await open((await admin.start()).verification_uri_complete);
  await second.$("decline").onclick();
  assert.equal(second.$("declined").hidden, false);
  const used = await open(verification_uri_complete);
  await used.$("decline").onclick();
  assert.equal(used.$("expired").hidden, false);
  const hostile = await open(origin + "/device?code=%3Cscript%3E&lang=fr");
  assert.equal(hostile.$("active").hidden, true);
  assert.equal(hostile.$("expired").hidden, false);
  assert.match(hostile.html, /<html lang="en"/);
  assert.equal(hostile.html.split("<script>").length, 3);
});
