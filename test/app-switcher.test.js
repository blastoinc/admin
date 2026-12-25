import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { checksum } = await import("../src/migrations.ts");
const { handle } = await import("../src/app.ts");
const { switcherOrigin } = await import("../src/app-switcher.ts");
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
  const { siblingOrigin, switcherApps } = await import("../src/app-switcher.ts");
  assert.equal(siblingOrigin("command-center", "admin.dev.blasto.dev"), "https://command.dev.blasto.dev");
  assert.equal(siblingOrigin("vibe", "admin.blasto.dev"), "https://vibe.blasto.dev");
  assert.equal(siblingOrigin("core", "admin.team.test"), "https://core.blasto.dev");
  assert.equal(siblingOrigin("bots", "localhost"), "https://bots.blasto.dev");
  const { switcherHostSuffix, switcherSiblingMap } = await import("../src/app-switcher.ts");
  assert.equal(switcherHostSuffix("admin.dev.blasto.dev"), "dev.blasto.dev");
  assert.equal(switcherHostSuffix("admin.blasto.dev"), "blasto.dev");
  assert.equal(switcherHostSuffix("localhost"), "blasto.dev");
  assert.equal(switcherHostSuffix(""), "blasto.dev");
  assert.deepEqual(switcherSiblingMap("admin.dev.blasto.dev"), {
    "command-center": "https://command.dev.blasto.dev",
    vibe: "https://vibe.dev.blasto.dev",
    pulse: "https://pulse.dev.blasto.dev",
    bots: "https://bots.dev.blasto.dev",
    admin: "https://admin.dev.blasto.dev",
  });
  const apps = switcherApps({}, new URL("https://admin.dev.blasto.dev/"));
  assert.deepEqual(apps.map(app => app.web_url), [
    "https://command.dev.blasto.dev", "https://core.dev.blasto.dev", "https://vibe.dev.blasto.dev",
    "https://pulse.dev.blasto.dev", "https://bots.dev.blasto.dev", "https://admin.dev.blasto.dev",
  ]);
  const local = switcherApps({}, new URL("http://localhost:8787/"));
  assert.equal(local.find(app => app.id === "vibe").web_url, "https://vibe.blasto.dev");
  assert.equal(local.find(app => app.id === "bots").web_url, "https://bots.blasto.dev");
  assert.match(renderHtml("en", true, "", [], "admin.dev.blasto.dev"), /"vibe":"https:\/\/vibe\.dev\.blasto\.dev"/);
  assert.match(renderHtml("en", true, "", [], ""), /"vibe":"https:\/\/vibe\.blasto\.dev"/);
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
    for (const id of ["command-center", "vibe", "pulse", "bots", "admin"])
      assert.ok(catalog["switcher_desc_" + id]?.trim());
  }
});

test("dashboard always shows the five-app switcher and never reuses a cache after 402", async () => {
  const elements = {}, cache = new Map();
  const document = {
    documentElement: {},
    querySelector: key => elements[key] ??= {},
  };
  let response;
  const context = {
    document, navigator: {}, URL, AbortController,
    BlastoUI: blastoUi(),
    sessionStorage: {
      getItem: k => cache.get(k), setItem: (k,v) => cache.set(k,v), removeItem: k => cache.delete(k),
    },
    fetch: async url => {
      if (url === "/api/app-switcher") return response;
      return { ok: true, json: async () => ({authenticated:true, tenants:[], licenses:[]}) };
    },
  };
  const script = pageScript(renderHtml("en", true));
  const refresh = async (status, entitled_apps) => {
    response = { status, ok: status === 200, json: async () => ({
      switcher: { current_app:"admin", revision:1, entitled_apps },
    }) };
    await runInNewContext("refreshApps()", context);
    assert.match(elements["#apps"].innerHTML, /Blasto Admin/);
    assert.match(elements["#apps"].innerHTML, /aria-label="Switch Blasto app"/);
    assert.match(elements["#apps"].innerHTML, /aria-haspopup="menu"/);
    assert.match(elements["#apps"].innerHTML, /aria-expanded="false"/);
    assert.match(elements["#apps"].innerHTML, /aria-current="page"/);
    assert.match(elements["#apps"].innerHTML, /class="app-grid"/);
    for (const name of ["Command Center", "Blasto Vibe", "Blasto Pulse", "Blasto Bots", "Blasto Admin"])
      assert.match(elements["#apps"].innerHTML, new RegExp(name));
    assert.doesNotMatch(elements["#apps"].innerHTML, /Blasto Core/);
    assert.match(elements["#apps"].innerHTML, /AI coding workspace/);
  };
  await runInNewContext(script, context);
  await refresh(200, entries.slice(-1));
  assert.equal(cache.size, 1);
  await refresh(402);
  assert.equal(cache.size, 0);
  await refresh(503);
  await refresh(200, []);
});

test("Spanish menu, keyboard wrapping, quick jump, safe navigation and cleanup", async () => {
  const events = {}, opened = [], assigned = [];
  let focused;
  const element = () => ({
    focus() { focused = this; },
    setAttribute(k,v) { this[k] = v; },
    removeAttribute(k) { delete this[k]; },
    scrollIntoView() {},
  });
  const trigger = element(), input = element(), status = element();
  const menuApps = entries.filter(app => app.id !== "core");
  const menu = { hidden:true, children:menuApps.map(element), querySelectorAll() { return this.children; } };
  const list = { children:menuApps.map(element) };
  const dialog = {
    querySelector: s => s === "input" ? input : status,
    showModal() { this.open = true; },
    close() { this.open = false; },
  };
  const host = { querySelector: s => s === "button" ? trigger : dialog };
  host.addEventListener = (type, fn, {signal}) => {
    host["on" + type] = fn;
    signal.addEventListener("abort", () => delete host["on" + type]);
  };
  const elements = { "#apps":host, "#blasto-app-switcher-menu":menu, "#jump-list":list };
  const document = {
    documentElement: {},
    querySelector: s => elements[s] ??= {},
    addEventListener(type, fn, {signal}) {
      events[type] = fn;
      signal.addEventListener("abort", () => delete events[type]);
    },
  };
  const context = {
    document, navigator:{}, URL, AbortController,
    BlastoUI: blastoUi(),
    location: {assign: url => assigned.push(url)},
    window: {open: (...args) => opened.push(args)},
    fetch: async url => ({
      ok:true, json: async () => url === "/api/app-switcher"
        ? {switcher: {current_app:"admin", revision:2, entitled_apps:[
          ...entries, {...entries[1], web_url:"javascript:void(0)", name:"unsafe"},
        ]}}
        : {authenticated:true, tenants:[], licenses:[]},
    }),
  };
  const script = pageScript(renderHtml("es", true));
  await runInNewContext(script, context);
  await runInNewContext("refreshApps()", context);
  assert.match(host.innerHTML, /Sus aplicaciones de Blasto/);
  assert.match(host.innerHTML, /aria-current="page"/);
  assert.doesNotMatch(host.innerHTML, /unsafe/);
  assert.equal(host.innerHTML.match(/<img class="blasto-app-icon"[^>]+alt="" aria-hidden="true">/g).length, 5);
  assert.match(host.innerHTML, /aria-label="Cambiar de aplicación de Blasto"/);
  assert.match(host.innerHTML, /Espacio de programación con IA/);
  assert.doesNotMatch(host.innerHTML, /Blasto Core/);
  assert.match(host.innerHTML, /role="menuitemradio" aria-checked="true"/);
  const key = (key, index = 0) => ({key, target:{dataset:{index}}, preventDefault() {}});
  trigger.onclick();
  menu.onkeydown(key("ArrowUp"));
  assert.equal(focused, menu.children[4]);
  menu.onkeydown(key("ArrowDown", 4));
  assert.equal(focused, menu.children[0]);
  const click = (index, button = 0) => host.onauxclick({
    button, target:{closest: () => ({dataset:{index}})}, preventDefault() { this.prevented = true; },
  });
  click(4);
  assert.equal(focused, trigger);
  assert.deepEqual(assigned, []);
  trigger.onclick();
  click(1, 1);
  assert.deepEqual(opened, [[menuApps[1].web_url, "_blank", "noopener,noreferrer"]]);
  const prior = document.activeElement = { ...element(), isConnected:true };
  events.keydown({...key("k"), ctrlKey:true});
  dialog.onkeydown(key("Tab"));
  assert.equal(focused, input);
  dialog.oncancel(key("Escape"));
  assert.equal(focused, prior);
  events.keydown({...key("k"), metaKey:true});
  assert.equal(focused, input);
  dialog.onkeydown(key("End"));
  assert.equal(input["aria-activedescendant"], "jump-4");
  dialog.onkeydown(key("Home"));
  assert.equal(input["aria-activedescendant"], "jump-0");
  input.value = "missing";
  input.oninput();
  assert.equal(status.textContent, catalogs.es.switcher_no_results);
  input.value = "ViBe";
  input.oninput();
  dialog.onkeydown(key("Enter"));
  assert.deepEqual(assigned, [menuApps[1].web_url]);
  assert.equal(focused, prior);
  runInNewContext("clearApps()", context);
  assert.match(host.innerHTML, /aria-haspopup="menu"/);
  assert.match(host.innerHTML, /Blasto Admin/);
  assert.match(host.innerHTML, /aria-current="page"/);
});
