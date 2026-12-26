import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, kit, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { checksum } = await import("../src/migrations.ts");
const { handle } = await import("../src/app.ts");
const { switcherApps, switcherOrigin } = await import("../src/app-switcher.ts");
const { catalogs } = await import("../src/i18n.ts");
const { renderHtml } = await import("../src/ui.ts");

const ids = ["command-center", "core", "vibe", "pulse", "bots", "admin"];
const names = ["Command Center", "Blasto Core", "Blasto Vibe", "Blasto Pulse", "Blasto Bots", "Blasto Admin"];
const entries = ids.map((id, i) => ({
  id, name: names[i], icon_key: id, web_url: "https://" + id + ".team.test",
  uri_scheme: ["core", "admin"].includes(id) ? null : "blasto-" + id + "://",
  sso_handoff: false,
}));
function fixture(env = {}) {
  const rows = new Map();
  const store = {
    get: k => rows.get(k),
    put: (k, v) => rows.set(k, v),
    delete: k => rows.delete(k),
    list: ({ prefix }) => [...rows].filter(([k]) => k.startsWith(prefix)),
  };
  const sid = "1".repeat(64);
  store.put("owner", { generation: "fixture" });
  store.put("session:" + sid, { generation: "fixture", until: Date.now() + 60000 });
  async function get(query = "", status = 200, signedIn = true) {
    const res = await handle(new Request("https://admin.team.test/api/app-switcher" + query, {
      headers: signedIn ? {cookie: "blasto_session=" + sid} : {},
    }), store, env);
    assert.equal(res.status, status);
    const body = await res.json();
    if (status !== 200) return body;
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(Object.keys(body).sort(), ["api_version", "switcher"]);
    assert.equal(body.api_version, "1");
    const s = body.switcher;
    assert.deepEqual(Object.keys(s).sort(), ["apps", "current_app", "entitled_apps", "revision"]);
    assert.equal(s.current_app, "admin");
    assert.deepEqual(s.apps.map(app => app.id), ids);
    assert.ok(Number.isSafeInteger(s.revision) && s.revision >= 0);
    return s;
  }
  function tenant(id, instance_urls = {}) {
    const t = { id, instance_urls, status: "active", updated_at: "2026-01-01" };
    store.put("tenant:" + id, t);
    return t;
  }
  function license(tenant_id, products, issued_at = "2026-01-01") {
    const id = tenant_id + issued_at;
    const l = { id, tenant_id, issued_at, expires_at: null, status: "active", entitlements: { products } };
    store.put("license:" + id, l);
    return l;
  }
  return { get, tenant, license, store, sid };
}

test("only the operator gate grants access, including when Core replaces local auth", async () => {
  const env = {};
  const { get, store, sid } = fixture(env);
  assert.equal((await get("", 401, false)).error, "Sign in required");
  assert.deepEqual((await get()).entitled_apps, entries.slice(-1));
  env.ADMIN_PUBLIC_URL = "https://console.team.test/path";
  assert.equal((await get()).entitled_apps[0].web_url, "https://console.team.test");
  env.ADMIN_PUBLIC_URL = "https://admin.example.com";
  assert.deepEqual((await get()).entitled_apps, []);
  env.CORE_SSO_URL = "https://sso.team.test";
  await get("", 401);
  store.put("session:" + await checksum(sid), {
    core_sid: "fixture", sub: "operator", role: "operator",
    checked_at: Date.now(), until: Date.now() + 60000,
  });
  delete env.ADMIN_PUBLIC_URL;
  assert.deepEqual((await get()).entitled_apps, [{ ...entries[5], sso_handoff: true }]);
});

test("sole tenant, canonical v1 metadata, unique apps and deterministic revisions", async () => {
  const env = { VIBE_URL: "https://other.team.test" };
  const { get, tenant, license } = fixture(env);
  const t = tenant("a", Object.fromEntries(entries.slice(0,-1).map(a => [a.id, a.web_url + "/path?q=x#y"])));
  assert.deepEqual((await get()).entitled_apps, entries.slice(-1));
  license("a", ["bots", "vibe", "core", "command-center", "pulse", "core"]);
  const state = await get();
  assert.deepEqual(state.entitled_apps, entries);
  assert.deepEqual(await get(), state);
  t.updated_at = "2026-01-02";
  const changed = await get();
  assert.notEqual(changed.revision, state.revision);
  delete t.instance_urls.vibe;
  assert.equal((await get()).entitled_apps[2].web_url, env.VIBE_URL);
  env.VIBE_URL = "https://vibe.team.test";
  assert.notEqual((await get()).revision, changed.revision);
});

test("multiple tenants only share deployment origins for entitled products", async () => {
  const { get, tenant, license } = fixture({
    BLASTO_CORE_URL: "https://core.team.test", BOTS_URL: "https://bots.team.test",
    PULSE_URL: "https://pulse.team.test",
  });
  tenant("a", { vibe: entries[2].web_url });
  tenant("b");
  license("a", ["vibe", "core"]);
  license("b", ["bots"]);
  assert.deepEqual((await get()).entitled_apps, [entries[1], entries[4], entries[5]]);
  assert.deepEqual((await get("?tenant_id=a")).entitled_apps, [entries[1], entries[2], entries[5]]);
  assert.deepEqual((await get("?tenant_id=unknown")).entitled_apps, [entries[5]]);
});

test("latest valid license, expiration, revocation, payment suspension and restoration", async () => {
  const env = { CORE_URL: entries[1].web_url, VIBE_URL: entries[2].web_url };
  const { get, tenant, license } = fixture(env);
  const t = tenant("a");
  license("a", ["core"]);
  const l = license("a", ["vibe"], "2026-01-02");
  const apps = async () => (await get("?tenant_id=a")).entitled_apps;
  assert.deepEqual(await apps(), [entries[2], entries[5]]);
  l.expires_at = "2020-01-01";
  assert.deepEqual(await apps(), [entries[1], entries[5]]);
  l.expires_at = null;
  l.status = "revoked";
  assert.deepEqual(await apps(), [entries[1], entries[5]]);
  l.status = "suspended_unpaid";
  assert.deepEqual(await apps(), [entries[5]]);
  l.status = "active";
  t.status = "suspended_unpaid";
  assert.deepEqual(await apps(), [entries[5]]);
  env.ADMIN_PUBLIC_URL = "http://admin.team.test";
  assert.deepEqual(await apps(), []);
  t.status = "active";
  assert.deepEqual(await apps(), [entries[2]]);
});

test("an expired trial grants only Free Core and Vibe in the app switcher", async () => {
  const env = {
    CORE_URL: entries[1].web_url, VIBE_URL: entries[2].web_url,
    PULSE_URL: entries[3].web_url, BOTS_URL: entries[4].web_url,
  };
  const { get, tenant, license } = fixture(env);
  tenant("a");
  const l = license("a", ["core", "vibe", "bots", "pulse", "command-center"]);
  l.plan = "trial";
  l.expires_at = "2020-01-01";
  assert.deepEqual((await get("?tenant_id=a")).entitled_apps, [entries[1], entries[2], entries[5]]);
});

test("origin validation rejects credentials, placeholders and non-local HTTP", () => {
  for (const url of [undefined, "", "https://", "javascript:void(0)", "https://app.example",
    "https://example.com", "https://example", "https://demo.example.org.", "https://*.team.test",
    "https://user@team.test", "http://localhost.team.test", "http://[::1]", "http://127.0.0.2"])
    assert.equal(switcherOrigin(url, true), undefined);
  for (const host of ["localhost", "127.0.0.1"]) {
    const url = "http://" + host + ":9000";
    assert.equal(switcherOrigin(url, false), undefined);
    assert.equal(switcherOrigin(url + "/app", true), url);
  }
  assert.equal(switcherOrigin("https://TEAM.test:8443/path", false), "https://team.test:8443");
});

test("sibling origins fill unset URLs on the shared Blasto environments", async () => {
  const { siblingOrigin } = await import("../src/app-switcher.ts");
  assert.equal(siblingOrigin("command-center", "admin.dev.blasto.dev"), "https://command.dev.blasto.dev");
  assert.equal(siblingOrigin("vibe", "admin.blasto.dev"), "https://vibe.blasto.dev");
  assert.equal(siblingOrigin("core", "admin.team.test"), "https://core.blasto.dev");
  assert.equal(siblingOrigin("bots", "localhost"), "https://bots.blasto.dev");
  const { switcherHostSuffix } = await import("../src/app-switcher.ts");
  assert.equal(switcherHostSuffix("admin.dev.blasto.dev"), "dev.blasto.dev");
  assert.equal(switcherHostSuffix("admin.blasto.dev"), "blasto.dev");
  assert.equal(switcherHostSuffix("localhost"), "blasto.dev");
  assert.equal(switcherHostSuffix(""), "blasto.dev");
  const apps = switcherApps({}, new URL("https://admin.dev.blasto.dev/"));
  assert.deepEqual(apps.map(app => app.web_url), [
    "https://command.dev.blasto.dev", "https://core.dev.blasto.dev", "https://vibe.dev.blasto.dev",
    "https://pulse.dev.blasto.dev", "https://bots.dev.blasto.dev", "https://admin.dev.blasto.dev",
  ]);
  const local = switcherApps({}, new URL("http://localhost:8787/"));
  assert.equal(local.find(app => app.id === "vibe").web_url, "https://vibe.blasto.dev");
  assert.equal(local.find(app => app.id === "bots").web_url, "https://bots.blasto.dev");
  const localAdmin = switcherApps({ BLASTO_LOCAL_MODE: "true" }, new URL("http://localhost:8787/"));
  assert.equal(localAdmin.find(app => app.id === "admin").web_url, "http://localhost:8787");
  const configured = switcherApps({ VIBE_URL: "https://vibe.team.test" }, new URL("https://admin.dev.blasto.dev/"));
  assert.equal(configured[2].web_url, "https://vibe.team.test");
});

test("shared dispatch serves only bundled SVG tiles and allows same-origin images", async () => {
  const { dispatch } = await import("../src/index.ts");
  const request = (path, method = "GET") =>
    dispatch(new Request("https://admin.team.test" + path, {method}), () => assert.fail());
  const page = await request("/");
  assert.match(page.headers.get("Content-Security-Policy"), /default-src 'none'; img-src 'self';/);
  for (const id of ids) {
    const response = await request("/app-icons/" + id + ".svg");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Type"), "image/svg+xml");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(response.headers.get("Cache-Control"), /max-age=/);
    assert.match(await response.text(), /^<svg .*viewBox="0 0 512 512"/);
  }
  assert.equal((await request("/app-icons/unknown.svg")).status, 404);
  assert.equal((await request("/app-icons/admin.svg", "POST")).status, 404);
});

test("both catalogs include all switcher labels", () => {
  for (const catalog of Object.values(catalogs)) {
    for (const key of ["aria_label", "menu_label", "sheet_title", "current_badge", "search_placeholder",
      "no_results", "shortcut_hint", "loading", "error", "retry", "opening_web", "close"])
      assert.ok(catalog["switcher_" + key]?.trim());
  }
  // The server-rendered rows and the shared menu describe each app with the same words.
  for (const [lang, catalog] of Object.entries(catalogs))
    for (const app of kit.getDefaultApps({ lang }))
      assert.equal(catalog["switcher_desc_" + app.id], app.description);
});

/** The list that the server embeds for a hostname. */
const bootList = (hostname, env = {}) => switcherApps(env, new URL("https://" + hostname + "/"));

/** Runs the dashboard and records every list it gives to the shared switcher. */
async function dashboard({ lang = "en", hostname = "admin.blasto.dev", apps = bootList(hostname), html, respond, session = {} } = {}) {
  const elements = {}, cache = new Map(), events = {}, ui = blastoUi();
  const context = {
    document: {
      documentElement: {}, querySelector: key => elements[key] ??= {},
      addEventListener: (type, fn) => { events[type] = fn; },
    },
    navigator: {}, URL, AbortController, BlastoUI: ui,
    location: { assign() {} },
    sessionStorage: {
      getItem: k => cache.get(k) ?? null, setItem: (k, v) => cache.set(k, v), removeItem: k => cache.delete(k),
    },
    fetch: async url => {
      if (url === "/api/app-switcher") return respond();
      return { ok: true, json: async () => ({ authenticated: true, tenants: [], licenses: [], ...session }) };
    },
  };
  await runInNewContext(pageScript(html ?? renderHtml(lang, true, "", apps)), context);
  return {
    elements, cache, events, ui, context,
    refresh: () => runInNewContext("refreshApps()", context),
    shown: () => ui.switchers.at(-1).apps,
  };
}
const hosts = [["admin.blasto.dev", "blasto.dev"], ["admin.dev.blasto.dev", "dev.blasto.dev"]];
const origins = domain => ["command", "core", "vibe", "pulse", "bots", "admin"].map(label => `https://${label}.${domain}`);

test("signed-out sign-in and setup pages show all six apps of the same environment", async () => {
  for (const [hostname, domain] of hosts)
    for (const session of [{ sso_enabled: true }, { setup_required: true }, {}]) {
      const page = await dashboard({ hostname, session: { authenticated: false, ...session }, respond: () => assert.fail() });
      assert.deepEqual(page.shown().map(app => app.id), ids);
      assert.deepEqual(page.shown().map(app => app.name), names);
      assert.deepEqual(page.shown().map(app => app.web_url), origins(domain));
      assert.equal(page.ui.switchers.at(-1).iconBase, "/app-icons/");
      assert.match(page.elements["#root"].innerHTML, /data-blasto-app-switcher/);
      assert.match(page.elements["#root"].innerHTML, /id="nav-sheet"[\s\S]*data-blasto-app-list/);
    }
});

test("401, 402, server errors, network errors and empty lists never collapse the switcher", async () => {
  const reply = (status, switcher) => () => ({ status, ok: status === 200, json: async () => ({ switcher }) });
  const list = apps => ({ current_app: "admin", revision: 1, ...apps });
  for (const [hostname, domain] of hosts)
    for (const respond of [
      reply(401), reply(402), reply(503), () => { throw new TypeError("offline"); },
      reply(200, list({ apps: [], entitled_apps: [] })), reply(200, undefined),
      reply(200, list({ entitled_apps: [{ ...entries[5], web_url: `https://admin.${domain}` }] })),
    ]) {
      const page = await dashboard({ hostname, respond });
      await page.refresh();
      assert.deepEqual(page.shown().map(app => app.id), ids);
      assert.deepEqual(page.shown().map(app => app.web_url), origins(domain));
    }
});

test("the dashboard falls back to the Blasto-resolved list that the server embedded", async () => {
  const { dispatch } = await import("../src/index.ts");
  const env = { VIBE_URL: "https://vibe.team.test" };
  for (const [hostname, domain] of hosts) {
    const response = await dispatch(new Request(`https://${hostname}/`), () => assert.fail(), env);
    const html = await response.text();
    const expected = origins(domain).with(2, env.VIBE_URL);
    assert.deepEqual(bootList(hostname, env).map(app => app.web_url), expected);
    assert.ok(html.includes("const bootApps = " + JSON.stringify(bootList(hostname, env)) + ";"));
    for (const session of [{ authenticated: false }, {}]) {
      const page = await dashboard({ html, session, respond: () => ({ status: 401, ok: false }) });
      if (session.authenticated !== false) await page.refresh();
      assert.deepEqual(page.shown().map(app => app.id), ids);
      assert.deepEqual(page.shown().map(app => app.web_url), expected);
    }
  }
});

test("no Admin browser script asks the shared kit for default addresses", async () => {
  const { renderDevice } = await import("../src/device-page.ts");
  const { topbarScript } = await import("../src/topbar.ts");
  const apps = bootList("admin.dev.blasto.dev");
  assert.equal(typeof kit.getDefaultApps, "function", "the shared kit still offers it");
  for (const lang of ["en", "es"])
    for (const html of [renderHtml(lang, true, "", apps), renderDevice(lang, "ABCD-EFGH", "", apps)]) {
      // The kit has its own script tag. Everything else on the page is Admin's.
      const own = html.replace(/<script data-blasto-ui>[\s\S]*?<\/script>/, "");
      assert.ok(own.length < html.length);
      assert.doesNotMatch(own, /getDefaultApps/);
      // A list that is not empty, so the kit never reaches its own default.
      assert.ok(own.includes(JSON.stringify(apps)));
    }
  assert.doesNotMatch(topbarScript(apps), /getDefaultApps/);
});

test("resolved addresses replace the defaults, unsafe ones do not, and 402 drops the cached list", async () => {
  let response;
  const page = await dashboard({
    apps: bootList("admin.blasto.dev", { VIBE_URL: "https://vibe.boot.test" }), respond: () => response,
  });
  const vibe = () => page.shown().find(app => app.id === "vibe").web_url;
  const answer = (status, apps) => {
    response = { status, ok: status === 200, json: async () => ({ switcher: { current_app: "admin", revision: 1, apps } }) };
    return page.refresh();
  };
  assert.equal(vibe(), "https://vibe.boot.test");
  await answer(200, [...entries, { ...entries[1], web_url: "javascript:void(0)", name: "unsafe" }]);
  assert.deepEqual(page.shown().map(app => app.web_url), entries.map(app => app.web_url));
  assert.ok(!page.shown().some(app => app.name === "unsafe"));
  assert.equal(page.cache.size, 1);
  // A failed refresh keeps the last list. A suspended license removes it.
  await answer(503);
  assert.equal(vibe(), entries[2].web_url);
  await answer(402);
  assert.equal(page.cache.size, 0);
  assert.equal(vibe(), "https://vibe.boot.test");
});

test("quick jump searches the same six apps in Spanish and opens them safely", async () => {
  const opened = [], assigned = [];
  const page = await dashboard({
    lang: "es",
    respond: () => ({ ok: true, status: 200, json: async () => ({ switcher: { current_app: "admin", revision: 2, apps: entries } }) }),
  });
  await page.refresh();
  Object.assign(page.context, { location: { assign: url => assigned.push(url) }, window: { open: (...args) => opened.push(args) } });
  const element = () => ({
    setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; }, scrollIntoView() {},
  });
  const input = { ...element(), value: "" }, status = element(), list = { children: entries.map(element) };
  const dialog = Object.assign(page.elements["#jump"] ??= {}, element(), {
    querySelector: s => s === "input" ? input : s === "#jump-list" ? list : status,
    showModal() { this.open = true; }, close() { this.open = false; },
  });
  const key = (key, more) => ({ key, preventDefault() {}, ...more });
  const open = () => page.events.keydown(key("k", { ctrlKey: true }));
  open();
  assert.equal(dialog.open, true);
  assert.equal(list.innerHTML.match(/role="option"/g).length, 6);
  assert.match(list.innerHTML, /Cree software con IA/);
  dialog.onkeydown(key("End"));
  assert.equal(input["aria-activedescendant"], "jump-5");
  dialog.onkeydown(key("ArrowDown"));
  assert.equal(input["aria-activedescendant"], "jump-0");
  input.value = "missing";
  input.oninput();
  assert.equal(status.textContent, catalogs.es.switcher_no_results);
  input.value = "ViBe";
  input.oninput();
  dialog.onkeydown(key("Enter"));
  assert.equal(dialog.open, false);
  assert.deepEqual(assigned, [entries[2].web_url]);
  input.value = "";
  open();
  const click = (index, button) => list.onauxclick({ button, target: { closest: () => ({ dataset: { index } }) } });
  click(1, 1);
  assert.deepEqual(opened, [[entries[1].web_url, "_blank", "noopener,noreferrer"]]);
  open();
  click(5, 0);
  assert.equal(assigned.length, 1, "the current app only closes the dialog");
});
