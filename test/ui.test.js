import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { renderHtml } = await import("../src/ui.ts");
const { renderDevice } = await import("../src/device-page.ts");
const { renderTopbar, topbarScript } = await import("../src/topbar.ts");
const { blastoUiScript, blastoUiStyles, themeHeadSnippet } = await import("../src/blasto-ui.ts");
const { uiStrings } = await import("../src/page-shell.ts");
const { catalogs } = await import("../src/i18n.ts");

const pages = ["en", "es"].flatMap((lang) => [renderHtml(lang, true), renderHtml(lang, false), renderDevice(lang, "ABCD-EFGH")]);

test("every page starts with the theme snippet and carries the shared components", () => {
  for (const html of pages) {
    assert.match(html, /<html [^>]*data-module="admin" data-blasto-module="admin"><head><script>/);
    assert.ok(html.split("<head>")[1].startsWith(themeHeadSnippet.trimEnd()));
    assert.ok(html.includes(blastoUiStyles) && html.includes(blastoUiScript));
    assert.match(html, /viewport-fit=cover/);
    assert.match(html, /--blasto-topbar-h: 56px/);
    for (const [, code] of html.matchAll(/<script(?: data-blasto-ui)?>([\s\S]*?)<\/script>/g)) new Function(code);
  }
  for (const html of [renderDevice("en", "ABCD-EFGH"), renderDevice("es", "ABCD-EFGH")]) {
    assert.match(html, /class="blasto-topbar"/);
    assert.match(html, /class="blasto-topbar-nav"/);
    assert.match(html, /aria-haspopup="menu"/);
    assert.match(html, /aria-label="Switch Blasto app"|aria-label="Cambiar de aplicación de Blasto"/);
    assert.match(html, /class="app-grid"/);
    assert.match(html, /Blasto Admin/);
    for (const name of ["Command Center", "Blasto Vibe", "Blasto Pulse", "Blasto Bots", "Blasto Admin"])
      assert.ok(html.includes(name));
    assert.equal(html.includes("Blasto Core"), false);
    assert.match(html, /min-width:44px/);
    assert.match(html, /@media\(max-width:430px\)/);
    assert.match(html, /tabindex="-1"/);
    assert.doesNotMatch(html, /class="blasto-topbar-signout"/);
  }
});

test("top bar keyboard navigation skips unconfigured apps", () => {
  const html = renderTopbar("en", [
    { id: "vibe", name: "Blasto Vibe", icon_key: "vibe", web_url: "https://vibe.team.test", uri_scheme: "blasto-vibe://", sso_handoff: false },
    { id: "admin", name: "Blasto Admin", icon_key: "admin", web_url: "https://admin.team.test", uri_scheme: null, sso_handoff: false },
  ]);
  assert.match(html, /aria-disabled="true"/);
  assert.match(html, /AI coding workspace/);
  const focused = [];
  const row = (name, disabled) => ({
    name, focus() { focused.push(name); },
    getAttribute: (key) => key === "aria-disabled" && disabled ? "true" : key === "aria-current" && name === "admin" ? "page" : null,
  });
  const items = [row("command", true), row("vibe", false), row("pulse", true), row("admin", false)];
  const trigger = { focus() { focused.push("trigger"); }, setAttribute() {} };
  const menu = { hidden: true, querySelectorAll: () => items, addEventListener(type, fn) { this["on" + type] = fn; } };
  const host = { querySelector: () => trigger, contains: () => true };
  const document = {
    getElementById: (id) => id === "apps" ? host : menu,
    querySelector: (id) => id === "#apps" ? host : menu,
    addEventListener() {},
  };
  runInNewContext(topbarScript, { document, location: { hostname: "admin.team.test" } });
  trigger.onclick();
  assert.deepEqual(focused, ["vibe"]);
  menu.onkeydown({ key: "ArrowDown", target: items[1], preventDefault() {} });
  assert.deepEqual(focused, ["vibe", "admin"]);
});

test("mobile top bar keeps the nine-dot switcher visible and tappable", () => {
  const html = renderTopbar("en", [
    { id: "admin", name: "Blasto Admin", icon_key: "admin", web_url: "https://admin.blasto.dev", uri_scheme: null, sso_handoff: false },
  ]);
  assert.match(html, /id="apps"/);
  assert.match(html, /class="app-mark"/);
  assert.match(html, /aria-label="Switch Blasto app"/);
  assert.match(html, /class="app-grid"/);
  assert.doesNotMatch(html, /display:\s*none[^}]*#apps|#apps[^}]*display:\s*none/);
  const page = renderHtml("en", true);
  assert.match(page, /\.blasto-topbar > #apps \{ display:flex; flex:none/);
  assert.match(page, /#apps \.app-mark[\s\S]*min-width:44px; min-height:44px/);
  assert.match(page, /@media\(max-width:430px\)/);
  assert.match(page, /#apps \{ position:static; min-width:44px \}/);
  assert.match(page, /#blasto-app-switcher-menu \{\s*position:absolute; top:calc\(100% \+ 6px\); left:8px; right:8px/);
  const guest = renderHtml("es", false);
  assert.match(guest, /Cambiar de aplicación de Blasto/);
  assert.match(guest, /app-grid/);
});

test("signed-in dashboard keeps Sign out on the far right of the unified top bar", async () => {
  const page = await dashboard();
  const html = page.elements["#root"].innerHTML;
  assert.match(html, /class="blasto-topbar"/);
  assert.match(html, /<header class="blasto-topbar"><div id="apps">/);
  assert.match(html, /class="blasto-topbar-nav"/);
  assert.match(html, /class="blasto-topbar-signout"[^>]*data-act="logout"/);
  assert.match(html, />Sign out</);
  assert.match(html, /aria-haspopup="menu"/);
  assert.match(html, /id="sheet-apps"/);
  assert.ok(html.indexOf('id="apps"') < html.indexOf('id="menu"'));
});

test("both catalogs translate every string of the shared components", () => {
  const defaults = blastoUiScript.match(/strings = \{([\s\S]*?)\n\s*\};/i)[1];
  const keys = [...defaults.matchAll(/(\w+): "/g)].map((match) => match[1]);
  assert.ok(keys.length > 10);
  for (const lang of ["en", "es"])
    assert.deepEqual(keys.filter((key) => !uiStrings(lang)[key]), []);
});

/** Runs the signed-in dashboard on stub elements. */
async function dashboard(session = {}, profile, routes = {}, globals = {}) {
  const elements = {}, ui = blastoUi(), requests = [];
  let theme = "system";
  ui.initTheme = (options) => {
    ui.onChange = options.onChange ?? ui.onChange;
    theme = options.profilePreference ?? theme;
  };
  ui.getPreference = () => theme;
  const document = { documentElement: {}, querySelector: (key) => elements[key] ??= {} };
  await runInNewContext(pageScript(renderHtml("en", true)), {
    document, navigator: {}, BlastoUI: ui, ...globals,
    FormData: class {
      constructor(form) { return Object.entries(form.fields); }
    },
    fetch: async (url, init) => {
      requests.push([init.method, url, init.body]);
      const route = routes[init.method + " " + url];
      return { ok: !route?.error, status: route?.error ? 404 : 200, json: async () => url === "/api/profile/theme" ? profile
        : route ?? { authenticated: true, tenants: [], licenses: [], ...session } };
    },
  });
  return {
    elements, ui, requests, theme: () => theme,
    click: (act) => document.onclick({ target: { closest: () => ({ dataset: { act } }) } }),
    choose: (value) => { theme = value; return ui.onChange(value); },
  };
}

test("invite actions page through results, reset after creation and distinguish saved from sent", async () => {
  const first = "/api/admin/invites?page=1&page_size=25";
  const second = "/api/admin/invites?page=2&page_size=25";
  const list = (page) => ({ data: {
    invites: [],
    pagination: { page, total: 26, total_pages: 2, has_prev: page === 2, has_next: page === 1 },
  } });
  const routes = {
    ["GET " + first]: list(1),
    ["GET " + second]: list(2),
    "POST /api/admin/invites": { data: { email_sent: false, email_error: catalogs.en.signupMailFailed } },
    "GET /api/admin/waitlist": { data: { requests: [] } },
    "POST /api/admin/waitlist/abc/approve": { data: { email_sent: true } },
  };
  const { click, elements, requests, ui } = await dashboard({}, undefined, routes);
  await click("tab:6");
  assert.match(elements["#root"].innerHTML, /data-act="invitePrev"[^>]* disabled/);
  await click("inviteNext");
  assert.equal(requests.at(-1)[1], second);
  assert.match(elements["#root"].innerHTML, /data-act="inviteNext"[^>]* disabled/);
  await click("invitePrev");
  assert.equal(requests.at(-1)[1], first);
  await click("inviteNext");

  const form = {
    isConnected: true, querySelector: () => ({}),
    fields: { code: "", max_uses: "1", email: " guest@example.org " },
  };
  const modal = Object.assign(elements["#modal"], {
    showModal() { this.open = true; }, close() { this.open = false; },
    querySelector: () => form, replaceChildren() {},
  });
  await click("newInvite");
  assert.ok(modal.innerHTML.includes(catalogs.en.inviteEmail));
  await form.onsubmit({ preventDefault() {} });
  assert.equal(modal.open, false);
  assert.equal(JSON.parse(requests.at(-2)[2]).email, "guest@example.org");
  assert.equal(requests.at(-1)[1], first);
  assert.equal(ui.calls.at(-1)[1], catalogs.en.signupMailFailed);
  assert.equal(ui.calls.at(-1)[2].kind, "warning");

  form.fields.email = "";
  routes["POST /api/admin/invites"] = { data: { email_sent: false } };
  await click("newInvite");
  await form.onsubmit({ preventDefault() {} });
  assert.ok(!("email" in JSON.parse(requests.at(-2)[2])));
  assert.equal(ui.calls.at(-1)[1], catalogs.en.signupCreated);

  await click("tab:7");
  await click("approveSignup:abc");
  assert.equal(ui.calls.at(-1)[1], catalogs.en.signupMailSent);
});

test("every waitlist row can be deleted after confirmation", async () => {
  const entry = (id, status, extra) => ({ id, status, name: id, email: id + "@example.org", company: "", use_case: "", ...extra });
  const requests = [
    entry("a", "pending"), entry("b", "approved", { invite_code: "BLASTO-AAAA-BBBB" }),
    entry("c", "declined"), entry("d", "archived"),
  ];
  const list = "GET /api/admin/waitlist", remove = "DELETE /api/admin/waitlist/a";
  const routes = { [list]: { data: { requests } }, [remove]: { data: { deleted: true } } };
  const prompts = [];
  let agree = false;
  const page = await dashboard({}, undefined, routes, { confirm: (text) => { prompts.push(text); return agree; } });
  const deletes = () => page.requests.filter(([method]) => method === "DELETE");
  await page.click("tab:7");
  const rows = page.elements["#root"].innerHTML.split("<tr").filter((row) => row.includes("@example.org"));
  assert.equal(rows.length, 4);
  for (const [i, { id, status }] of requests.entries()) {
    assert.match(rows[i], new RegExp('data-act="deleteSignup:' + id + '" class="btn btn-danger">' + catalogs.en.delete));
    for (const act of ["approveSignup:", "declineSignup:"])
      assert.equal(rows[i].includes(act + id), status === "pending");
    assert.equal(rows[i].includes('data-act="copySignup"'), status === "approved");
    assert.equal(rows[i].includes("<code>BLASTO-AAAA-BBBB</code>"), status === "approved");
  }

  await page.click("deleteSignup:a");
  assert.deepEqual(prompts, [catalogs.en.confirmRequest]);
  assert.equal(deletes().length, 0);

  agree = true;
  routes[list] = { data: { requests: requests.slice(1) } };
  await page.click("deleteSignup:a");
  assert.deepEqual(deletes(), [["DELETE", "/api/admin/waitlist/a", undefined]]);
  assert.deepEqual(page.requests.at(-1).slice(0, 2), ["GET", "/api/admin/waitlist"]);
  assert.ok(!page.elements["#root"].innerHTML.includes("deleteSignup:a"));
  assert.ok(page.ui.calls.some(([, message]) => message === catalogs.en.requestDeleted));

  // A failed delete reports the error and neither claims success nor draws the list again.
  routes[remove] = { error: "Not found", message: catalogs.en["Not found"] };
  const run = page.ui.runAction;
  let result;
  page.ui.runAction = async (...args) => (result = await run(...args));
  const seen = page.ui.calls.length, sent = page.requests.length;
  await page.click("deleteSignup:a");
  assert.equal(result.ok, false);
  assert.equal(result.error.message, catalogs.en["Not found"]);
  assert.ok(!page.ui.calls.slice(seen).some(([, message]) => message === catalogs.en.requestDeleted));
  assert.equal(page.requests.length, sent + 1);
});

test("Settings offers the theme control and a local owner keeps the choice in the browser", async () => {
  const page = await dashboard();
  const settings = catalogs.en.settings;
  const tab = page.elements["#header"]?.innerHTML ?? Object.values(page.elements).map((e) => e.innerHTML).join("");
  const act = [...tab.matchAll(/data-act="(tab:\d+)"[^>]*>([^<]*)/g)].find((match) => match[2].trim() === settings);
  assert.ok(act, "Settings is in the navigation");
  await page.click(act[1]);
  assert.match(page.elements["#root"].innerHTML, /data-theme-control|theme-control/);
  await page.choose("dark");
  assert.ok(!page.requests.some(([, url]) => url === "/api/profile/theme"));
  assert.ok(page.ui.calls.some(([, message]) => message === catalogs.en.themeSaved));
});

test("Core sign-in applies the profile theme, saves changes and reports a failed sync", async () => {
  const user = { username: "ada", theme_preference: "dark" };
  const page = await dashboard({ sso_enabled: true, user }, { synced: false });
  assert.equal(page.theme(), "dark");
  await page.choose("light");
  assert.deepEqual(page.requests.at(-1), ["PUT", "/api/profile/theme", '{"theme_preference":"light"}']);
  assert.ok(page.ui.calls.some(([, message]) => message === catalogs.en.themeLocal));
});

test("commercial invoices show localized amounts, available actions and submit annual orders", async () => {
  const { click, elements, requests } = await dashboard({}, undefined, {
    "GET /api/admin/invoices": {
      options: { methods: ["po"], terms: ["net_30"], modes: ["on_payment"] },
      invoices: [{ id: "i", invoice_number: "INV-2028-123456", po_number: "<order>", tenant_id: "t",
        amount_cents: 1500, due_at: "2028-03-02T00:00:00Z", actions: ["mark-paid"], status: "draft",
        payment_method: "po", net_terms: "net_30" }],
    },
    "GET /api/admin/tenants": { tenants: [{ id: "t", email: "owner@example.org", name: "Owner" }] },
  });
  await click("tab:9");
  const html = elements["#root"].innerHTML;
  assert.match(html, /INV-2028-123456/);
  assert.match(html, /&lt;order&gt;/);
  assert.match(html, /\$15.00/);
  assert.match(html, /invoice:i:mark-paid/);
  assert.doesNotMatch(html, /invoice:i:void|2028-03-02T/);
  const form = { isConnected: true, querySelector: () => ({}), fields: { tenant_id: "t", amount_cents: "1500" } };
  const modal = Object.assign(elements["#modal"], {
    showModal() { this.open = true; }, close() { this.open = false; },
    querySelector: () => form, replaceChildren() {},
  });
  await click("newInvoice");
  assert.match(modal.innerHTML, /Net 30/);
  await form.onsubmit({ preventDefault() {} });
  const post = requests.find(([method, url]) => method === "POST" && url === "/api/admin/invoices");
  assert.equal(JSON.parse(post[2]).amount_cents, 1500);
});
