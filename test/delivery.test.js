// How pages and static files reach the browser: what it may keep, what it must never keep, and the first load.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, loadsScripts, pageAssets, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { default: worker, AdminDO } = await import("../src/index.ts");
const { assetBody } = await import("../src/assets.ts");
const { catalogs } = await import("../src/i18n.ts");
const { renderHtml } = await import("../src/ui.ts");

const origin = "https://admin.blasto.dev";
const forever = "public, max-age=31536000, immutable", checked = "public, max-age=0, must-revalidate";
const names = ["blasto-ui.css", "blasto-ui.js", "dashboard.css", "dashboard.js", "copy-en.js", "copy-es.js"];
const fonts = ["fonts/geist-mono.woff2", "fonts/geist.woff2", "fonts/outfit.woff2"];
const hashOf = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);

function service() {
  const map = new Map();
  const kv = {
    get: (key) => structuredClone(map.get(key)),
    put: (key, value) => map.set(key, structuredClone(value)),
    delete: (key) => map.delete(key),
    list: ({ prefix }) => [...map].filter(([key]) => key.startsWith(prefix)),
  };
  let passes = 0, cookie = "";
  const admin = new AdminDO({
    storage: { kv, transactionSync: (fn) => fn() },
    blockConcurrencyWhile: (fn) => { passes++; return fn(); },
  }, {});
  const env = { ADMIN: { idFromName: (name) => name, get: () => admin } };
  async function send(path, { method = "GET", body, headers = {} } = {}) {
    const response = await worker.fetch(new Request(origin + path, {
      method, headers: { cookie, "Content-Type": "application/json", ...headers }, body: body && JSON.stringify(body),
    }), env);
    cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return response;
  }
  return {
    map, send,
    json: async (path, options) => (await send(path, options)).json(),
    passes: () => passes,
    cookie: (value) => { if (value !== undefined) cookie = value; return cookie; },
    setup: () => send("/api/auth/setup", { method: "POST", body: { username: "owner", password: "test password" } }),
  };
}

test("a page names every file by its content, and only that address stays for good", async () => {
  const { send } = service();
  const seen = new Set();
  for (const [path, headers] of [["/", {}], ["/", { "Accept-Language": "es" }], ["/device?code=ABCD-EFGH", {}]]) {
    const html = await (await send(path, { headers })).text();
    const addresses = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1]);
    assert.equal(addresses.length, pageAssets(html).length);
    for (const address of addresses) {
      const response = await send(address), body = await response.text();
      const name = address.split("/").at(-1).split("?")[0];
      seen.add(name);
      assert.equal(response.status, 200, address);
      assert.ok(address.endsWith("?v=" + hashOf(body)), address);
      assert.equal(response.headers.get("cache-control"), forever, address);
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.equal(response.headers.get("content-type"), (name.endsWith(".css") ? "text/css" : "text/javascript") + ";charset=utf-8");
      assert.equal(response.headers.get("set-cookie"), null);
    }
  }
  assert.deepEqual([...seen].sort(), [...names].sort());
});

test("an old, invented or missing version is checked on every use and never pinned", async () => {
  const { send } = service();
  for (const name of [...names, ...fonts]) {
    const path = "/assets/" + name, etag = '"' + hashOf(assetBody(name)) + '"';
    for (const version of ["", "?v=", "?v=0000000000000000", "?x=1"]) {
      const response = await send(path + version);
      assert.deepEqual([response.status, response.headers.get("cache-control"), response.headers.get("etag")], [200, checked, etag]);
    }
    for (const tag of [etag, "W/" + etag, '"other", ' + etag]) {
      const same = await send(path, { headers: { "If-None-Match": tag } });
      assert.deepEqual([same.status, await same.text(), same.headers.get("cache-control")], [304, "", checked]);
    }
    assert.equal((await send(path, { headers: { "If-None-Match": '"other"' } })).status, 200);
  }
  for (const path of ["/assets/", "/assets/unknown.js", "/assets/dashboard.js/x", "/assets/%2e%2e%2fapi/admin/licenses", "/assets/service.blastospec"]) {
    const response = await send(path);
    assert.deepEqual([response.status, response.headers.get("cache-control")], [404, "no-store"], path);
  }
  assert.equal((await send("/assets/dashboard.js", { method: "POST" })).status, 404);
});

test("pages, licenses, trust, installer and account answers are never stored, signed in or not", async () => {
  const paths = ["/", "/device?code=ABCD-EFGH", "/healthz", "/missing", "/api/missing",
    "/api/auth/session", "/api/auth/session?view=dashboard", "/api/app-switcher", "/api/profile/theme",
    "/api/admin/overview", "/api/admin/tenants", "/api/admin/licenses", "/api/admin/codes", "/api/admin/invoices",
    "/api/admin/billing", "/api/admin/audit", "/api/admin/outbox", "/api/admin/invites", "/api/admin/waitlist",
    "/api/admin/trust/capabilities", "/api/health", "/api/capabilities", "/api/billing/catalog", "/api/v1/free-premium/status",
    "/api/v1/installer/release", "/api/v1/installer/package", "/api/recovery/snapshots", "/api/migrations/status"];
  const posts = { "/api/licenses/verify": { tenant_id: "x" }, "/api/v1/licenses/checkin": { license_key: "x" },
    "/api/licenses/redeem": { code: "x" }, "/api/v1/installer/device": { client: "x" },
    "/api/v1/installer/device/token": { device_code: "x" }, "/api/auth/login": { username: "x", password: "x" } };
  const { send, setup } = service();
  for (const signedIn of [false, true]) {
    if (signedIn) assert.equal((await setup()).headers.get("cache-control"), "no-store");
    for (const path of paths)
      // A version in the address must not turn an answer into a static file.
      for (const address of [path, path + (path.includes("?") ? "&" : "?") + "v=" + hashOf(assetBody("dashboard.js"))])
        assert.match((await send(address)).headers.get("cache-control") ?? "", /^(private, )?no-store$/, address);
    for (const [path, body] of Object.entries(posts))
      assert.match((await send(path, { method: "POST", body })).headers.get("cache-control") ?? "", /^(private, )?no-store$/, path);
  }
});

test("static files hold nothing from a request, the configuration or the account", () => {
  const apps = [{ id: "vibe", web_url: "https://tenant-secret.test" }];
  const html = renderHtml("en", true, "site-key-test", apps);
  assert.ok(html.includes("site-key-test") && html.includes("tenant-secret.test"));
  for (const name of names) assert.doesNotMatch(assetBody(name), /site-key-test|tenant-secret|LICENSE_SIGNING_SECRET|SERVICE_SECRET=/);
  // The bridge offers exactly the files that Blasto allows.
  const rule = readFileSync(new URL("../blasto/delivery.blasto", import.meta.url), "utf8");
  assert.deepEqual(rule.match(/return "([^"]+\.css [^"]+)"/)[1].split(" "), [...names, ...fonts]);
});

test("the shared styles name every brand font by its content, and the page may load it", async () => {
  const { send } = service();
  const styles = assetBody("blasto-ui.css");
  const named = [...styles.matchAll(/font-family: "([^"]+)"; src: url\("(fonts\/[\w-]+\.woff2)\?v=(\w+)"\)/g)];
  assert.deepEqual(named.map((match) => match[1]), ["Outfit", "Geist", "Geist Mono"]);
  assert.deepEqual(named.map((match) => match[2]).sort(), fonts);
  for (const [, , path, hash] of named) {
    const response = await send(`/assets/${path}?v=${hash}`), body = Buffer.from(await response.arrayBuffer());
    assert.deepEqual([response.status, response.headers.get("content-type"), response.headers.get("cache-control")], [200, "font/woff2", forever]);
    assert.equal(hashOf(body), hash);
    assert.equal(body.toString("latin1", 0, 4), "wOF2");
  }
  assert.match((await send("/")).headers.get("content-security-policy"), /font-src 'self'/);
});

test("the dashboard lists come with the session only after the server confirmed it", async () => {
  const { json, setup, passes, cookie, map } = service();
  const path = "/api/auth/session?view=dashboard";
  assert.ok(!("dashboard" in await json(path)), "before setup");
  await setup();
  await json("/api/admin/licenses", { method: "POST", body: { email: "customer@example.org", plan: "pro" } });
  await json("/api/admin/licenses", { method: "POST", body: { email: "trial@example.org", plan: "trial" } });

  const before = passes();
  const { dashboard, authenticated } = await json(path);
  assert.equal(passes(), before + 1, "one pass through the gate");
  assert.equal(authenticated, true);
  // The same records as the separate endpoints.
  const body = async (name) => {
    const { ok, api_version, ...data } = await json("/api/admin/" + name);
    return data;
  };
  assert.deepEqual(dashboard, { overview: await body("overview"), ...await body("tenants"), ...await body("licenses") });
  assert.deepEqual([dashboard.overview.total_licenses, dashboard.overview.active_trials, dashboard.licenses.length], [2, 1, 2]);

  for (const other of ["/api/auth/session", "/api/auth/session?view=", "/api/auth/session?view=licenses"])
    assert.ok(!("dashboard" in await json(other)), other);

  const denied = async (why) => {
    const response = await json(path);
    assert.equal(response.authenticated, false, why);
    assert.doesNotMatch(JSON.stringify(response), /dashboard|example\.org|license/, why);
  };
  const valid = cookie(), [key] = [...map.keys()].filter((name) => name.startsWith("session:"));
  cookie("");
  await denied("no cookie");
  cookie("blasto_session=" + "0".repeat(64));
  await denied("invented session");
  cookie(valid);
  const record = map.get(key);
  map.set(key, { ...record, until: Date.now() - 1 });
  await denied("expired session");
  map.set(key, { ...record, generation: "old" });
  await denied("session of an earlier factor");
  map.set(key, record);
  assert.ok("dashboard" in await json(path));
  // A damaged record must not lock the owner out of the page.
  map.set("tenant:broken", null);
  const broken = await json(path);
  assert.deepEqual([broken.authenticated, "dashboard" in broken], [true, false]);
  map.delete("tenant:broken");
  await json("/api/auth/logout", { method: "POST", body: {} });
  cookie(valid);
  await denied("signed out");
});

/** Runs the page on stub elements. answer(path) gives the data of a request. */
function open(answer, { lang = "en", known = true, navigator = {} } = {}) {
  const elements = {}, requests = [], loaded = [], ui = blastoUi();
  const document = { documentElement: {}, querySelector: (key) => elements[key] ??= {} };
  const context = loadsScripts({
    document, navigator, BlastoUI: ui,
    fetch: async (url) => {
      requests.push(url);
      return { ok: true, status: 200, json: async () => answer(url) };
    },
  }, loaded);
  const running = runInNewContext(pageScript(renderHtml(lang, known)), context);
  return { context, document, elements, loaded, requests, running, ui, root: () => elements["#root"].innerHTML ?? "" };
}
const lists = (name) => ({
  overview: { active_tenants: 1 }, tenants: [{ id: "t", name, email: "owner@example.org", status: "active" }], licenses: [],
});

test("the first dashboard needs one request, and every later one asks the server again", async () => {
  let current = "First";
  const page = open((url) => url.startsWith("/api/auth/session")
    ? { authenticated: true, dashboard: lists("First") }
    : { active_tenants: 2, ...lists(current) });
  await page.running;
  assert.deepEqual(page.requests, ["/api/auth/session?view=dashboard", "/api/app-switcher"]);
  assert.match(page.elements["#records"].innerHTML, /First/);
  current = "Second";
  await page.document.onclick({ target: { closest: () => ({ dataset: { act: "tab:0" } }) } });
  assert.deepEqual(page.requests.slice(2), ["/api/admin/overview", "/api/admin/tenants", "/api/admin/licenses"]);
  assert.match(page.elements["#records"].innerHTML, /Second/);
  assert.doesNotMatch(page.elements["#records"].innerHTML, /First/);
});

test("the page says that it is loading and shows no list before the session is confirmed", async () => {
  for (const [lang, copy] of Object.entries(catalogs)) {
    const html = renderHtml(lang, true);
    const placeholder = html.split('<div id="root">')[1].split('<div class="blasto-nav-backdrop"')[0];
    assert.ok(placeholder.includes('role="status">' + copy.pageLoading));
    assert.doesNotMatch(placeholder, /<table|<strong|\d{2,}/);
  }
  let answer;
  const page = open(() => new Promise((resolve) => { answer = resolve; }));
  await new Promise(setImmediate);
  assert.equal(page.root(), "");
  assert.deepEqual(page.requests, ["/api/auth/session?view=dashboard"]);
  answer({ authenticated: false });
  await page.running;
  assert.ok(page.root().includes(catalogs.en.loginHelp));
});

test("another language loads on demand, the newest choice wins and a failed file keeps the page", async () => {
  const page = open(() => ({ authenticated: false }));
  await page.running;
  assert.deepEqual(page.loaded, []);
  const choose = (value) => {
    const target = { id: "language", value };
    return Promise.resolve(page.document.onchange({ target })).then(() => target.value);
  };
  const scripts = [];
  page.document.head.append = (script) => scripts.push(script);

  const failed = choose("es");
  scripts.pop().onerror();
  assert.equal(await failed, "en", "the control returns to the language on screen");
  assert.equal(page.document.documentElement.lang, "en");
  assert.equal(page.document.cookie, undefined);
  assert.ok(page.ui.calls.some(([kind, message]) => kind === "toast" && message === catalogs.en.requestFailed));

  const slow = choose("es"), back = choose("en");
  await back;
  const script = scripts.pop();
  runInNewContext(assetBody("copy-es.js"), page.context);
  script.onload();
  await slow;
  assert.equal(page.document.documentElement.lang, "en");
  await choose("es");
  assert.equal(scripts.length, 0, "a loaded language stays in memory");
  assert.ok(page.root().includes(catalogs.es.loginHelp));

  // The device language needs a second file. If it cannot load, the page opens in its own language.
  const other = open(() => ({ authenticated: false }), { known: false, navigator: { languages: ["es"] } });
  await other.running;
  assert.deepEqual([other.loaded, other.document.documentElement.lang], [["copy-es.js"], "es"]);
});

test("the page script leaves window.open to the app menu", () => {
  assert.doesNotMatch(assetBody("dashboard.js"), /^(?:async )?function open\b|^(?:var|let|const) open\b/m);
  assert.match(assetBody("dashboard.js"), /window\.open\(app\.web_url/);
});
