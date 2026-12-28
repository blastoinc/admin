import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageAssets, pageScript, withStyles } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { renderHtml } = await import("../src/ui.ts");
const { renderDevice } = await import("../src/device-page.ts");
const { renderTopbar, topbarScript } = await import("../src/topbar.ts");
const { switcherApps } = await import("../src/app-switcher.ts");
const { blastoUiScript, blastoUiStyles, blastoUiVersion, themeHeadSnippet } = await import("../src/blasto-ui.ts");
const { assetBody } = await import("../src/assets.ts");
const { uiStrings } = await import("../src/page-shell.ts");
const { catalogs } = await import("../src/i18n.ts");

const pages = ["en", "es"].flatMap((lang) => [renderHtml(lang, true), renderHtml(lang, false), renderDevice(lang, "ABCD-EFGH")]);

test("every page starts with the theme snippet and carries the shared components", () => {
  for (const html of pages) {
    assert.match(html, /<html [^>]*data-module="admin" data-blasto-module="admin"><head><script>/);
    assert.ok(html.split("<head>")[1].startsWith(themeHeadSnippet.trimEnd()));
    assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="/app-icons/admin.svg">'));
    assert.deepEqual(pageAssets(html).filter((name) => name.startsWith("blasto-ui.")), ["blasto-ui.css", "blasto-ui.js"]);
    assert.ok(assetBody("blasto-ui.css").includes(blastoUiStyles));
    assert.equal(assetBody("blasto-ui.js"), blastoUiScript);
    assert.match(html, /viewport-fit=cover/);
    assert.match(withStyles(html), /--blasto-topbar-h: 56px/);
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Function(code);
    for (const name of pageAssets(html)) if (name.endsWith(".js")) new Function(assetBody(name));
  }
  assert.equal(blastoUiVersion, "2.5.0");
});

const appIds = ["command-center", "core", "vibe", "pulse", "bots", "admin"];
/** The controls of a top bar, from left to right. */
const barOrder = (html) => [...html.split("<header")[1].split("</header>")[0]
  .matchAll(/class="[^"]*\b(blasto-(?:topbar-(?:menu|brand|title|spacer|account)|app-switcher-btn))\b/g)].map((match) => match[1]);
const rowIds = (html) => [...html.matchAll(/data-blasto-app="([^"]+)"/g)].map((match) => match[1]);

test("server-rendered pages list the same six apps in the menu and the mobile sheet", () => {
  for (const [host, domain] of [["admin.blasto.dev", "blasto.dev"], ["admin.dev.blasto.dev", "dev.blasto.dev"]])
    for (const lang of ["en", "es"]) {
      const apps = switcherApps({}, new URL("https://" + host + "/device"));
      const html = renderDevice(lang, "ABCD-EFGH", "", apps);
      assert.ok(html.includes(renderTopbar(lang, apps)));
      assert.deepEqual(barOrder(html), ["blasto-topbar-menu", "blasto-app-switcher-btn", "blasto-topbar-brand", "blasto-topbar-spacer"]);
      const [menu, sheet] = [html.split('id="blasto-app-menu"')[1].split("</header>")[0], html.split('id="nav-sheet"')[1].split("<main")[0]];
      for (const list of [menu, sheet]) {
        assert.deepEqual(rowIds(list), appIds);
        assert.deepEqual([...list.matchAll(/ href="([^"]+)"/g)].map((match) => match[1]).filter((url) => url !== "/"),
          ["command", "core", "vibe", "pulse", "bots", "admin"].map((label) => "https://" + label + "." + domain));
        for (const id of appIds) assert.ok(list.includes(catalogs[lang]["switcher_desc_" + id]));
        assert.match(list, /data-blasto-app="admin"[^>]*aria-current="page"[\s\S]*blasto-app-item-check/);
      }
      assert.match(menu, /role="menuitem"/);
      assert.doesNotMatch(sheet, /role="menuitem"/);
      assert.ok(html.includes('aria-label="' + catalogs[lang].switcher_aria_label + '"'));
    }
});

test("the top bar script connects the mobile sheet and the switcher with Admin's icons", () => {
  const apps = switcherApps({}, new URL("https://admin.dev.blasto.dev/"));
  const ui = blastoUi();
  runInNewContext(topbarScript(apps), { BlastoUI: ui });
  assert.equal(ui.sheets.length, 1);
  assert.equal(ui.switchers[0].iconBase, "/app-icons/");
  assert.equal(JSON.stringify(ui.switchers[0].apps), JSON.stringify(apps));
});

test("the shared bar is 56px high, the menu 280px wide, and phones swap the switcher for the menu button", () => {
  assert.match(blastoUiStyles, /--blasto-topbar-h: 56px/);
  assert.match(blastoUiStyles, /\.blasto-app-menu \{[^}]*width: 280px/);
  assert.match(blastoUiStyles, /:has\(> \.blasto-topbar-menu\) > :is\(\.blasto-app-switcher, [^{]*\{ display: none/);
  // Admin does not override the shared sizes.
  for (const html of pages)
    assert.doesNotMatch(withStyles(html).replace(blastoUiStyles, ""), /--blasto-topbar-h:|\.blasto-app-(menu|switcher)[^{}<]*\{/);
});

test("the signed-in dashboard follows the shared order and repeats the apps in the mobile sheet", async () => {
  const page = await dashboard();
  const html = page.elements["#root"].innerHTML;
  assert.deepEqual(barOrder(html), ["blasto-topbar-menu", "blasto-app-switcher-btn", "blasto-topbar-brand",
    "blasto-topbar-title", "blasto-topbar-spacer", "blasto-topbar-account"]);
  assert.match(html, /<img src="\/app-icons\/admin\.svg" alt=""><span class="blasto-topbar-name">Blasto Admin</);
  assert.match(html, /class="blasto-topbar-title">Dashboard</);
  assert.match(html, /data-act="logout">Sign out<\/button><\/div><\/header>/);
  const sheet = html.split('id="nav-sheet"')[1].split('id="account-sheet"')[0];
  assert.match(sheet, /data-blasto-app-list/);
  assert.match(sheet, /class="nav-item" data-act="tab:8"/);
  assert.match(html, /<nav class="page-nav"[^>]*><button[^>]*data-act="tab:0" aria-current="page"/);
  assert.ok(page.ui.sheets.includes(page.elements["#nav-sheet"]) && page.ui.sheets.includes(page.elements["#account-sheet"]));
  assert.deepEqual(Array.from(page.ui.switchers.at(-1).apps, (app) => app.id), appIds);
});

test("both catalogs translate every string of the shared components", () => {
  const defaults = blastoUiScript.match(/strings = \{([\s\S]*?)\n\s*\};/i)[1].split("es: {")[0];
  const keys = [...defaults.matchAll(/(\w+): "/g)].map((match) => match[1]);
  assert.ok(keys.includes("switchApp") && keys.length > 20);
  for (const lang of ["en", "es"])
    assert.deepEqual(keys.filter((key) => !uiStrings(lang)[key]), []);
});

/** Runs the signed-in dashboard on stub elements. */
async function dashboard(session = {}, profile, routes = {}, kit = {}) {
  const elements = {}, ui = Object.assign(blastoUi(), kit), requests = [];
  let theme = "system";
  ui.initTheme = (options) => {
    ui.onChange = options.onChange ?? ui.onChange;
    theme = options.profilePreference ?? theme;
  };
  ui.getPreference = () => theme;
  const document = { documentElement: {}, querySelector: (key) => elements[key] ??= {} };
  const apps = switcherApps({}, new URL("https://admin.blasto.dev/"));
  await runInNewContext(pageScript(renderHtml("en", true, "", apps)), {
    document, navigator: {}, BlastoUI: ui,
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

test("turning off the second factor asks for a code and never reloads the page", async () => {
  const { elements, requests, click } = await dashboard({ totp_enabled: true });
  let shown = 0;
  elements["#modal"].showModal = () => { shown++; };
  const before = requests.length;
  await click("totp");
  assert.equal(shown, 1);
  assert.match(elements["#modal"].innerHTML, /<form/);
  assert.equal(requests.length, before);
});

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
  const inviteGets = () => requests.filter(([method, url]) => method === "GET" && url.startsWith("/api/admin/invites?"));
  const invitePosts = () => requests.filter(([method, url]) => method === "POST" && url === "/api/admin/invites");
  await click("tab:6");
  assert.match(elements["#root"].innerHTML, /data-act="invitePrev"[^>]* disabled/);
  await click("inviteNext");
  assert.equal(inviteGets().at(-1)[1], second);
  assert.match(elements["#root"].innerHTML, /data-act="inviteNext"[^>]* disabled/);
  await click("invitePrev");
  assert.equal(inviteGets().at(-1)[1], first);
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
  assert.equal(JSON.parse(invitePosts().at(-1)[2]).email, "guest@example.org");
  assert.equal(inviteGets().at(-1)[1], first);
  assert.equal(ui.calls.at(-1)[1], catalogs.en.signupMailFailed);
  assert.equal(ui.calls.at(-1)[2].kind, "warning");

  form.fields.email = "";
  routes["POST /api/admin/invites"] = { data: { email_sent: false } };
  await click("newInvite");
  await form.onsubmit({ preventDefault() {} });
  assert.ok(!("email" in JSON.parse(invitePosts().at(-1)[2])));
  assert.equal(ui.calls.at(-1)[1], catalogs.en.signupCreated);

  await click("approveSignup:abc");
  assert.equal(ui.calls.at(-1)[1], catalogs.en.signupMailSent);
});

test("the owner approves the ticked waitlist requests in one step", async () => {
  const entry = (id, status) => ({ id, status, name: id, email: id + "@example.org", company: "", use_case: "" });
  const list = "GET /api/admin/waitlist", approve = (id) => "POST /api/admin/waitlist/" + id + "/approve";
  const routes = {
    [list]: { data: { requests: [entry("a", "pending"), entry("b", "pending"), entry("c", "pending"), entry("d", "declined")] } },
    [approve("a")]: { error: "Not found", message: catalogs.en["Not found"] },
    [approve("b")]: { data: { email_sent: false, email_error: catalogs.en.signupMailFailed } },
    [approve("c")]: { data: { email_sent: true } },
    "GET /api/admin/invites?page=1&page_size=25": { data: {
      invites: [], pagination: { page: 1, total: 0, total_pages: 1, has_prev: false, has_next: false },
    } },
  };
  const prompts = [];
  let agree = false, ticked = [];
  const page = await dashboard({}, undefined, routes, { confirmDialog: async (text, options) => { prompts.push([text, { ...options }]); return agree; } });
  const posts = () => page.requests.filter(([method]) => method === "POST").map(([, url]) => url);
  await page.click("tab:6");
  const root = page.elements["#root"];
  root.querySelectorAll = (selector) =>
    selector === "[data-request]:checked" ? ticked.map((request) => ({ dataset: { request } })) : [];
  assert.deepEqual([...root.innerHTML.matchAll(/type="checkbox" data-request="(\w+)"/g)].map((match) => match[1]), ["a", "b", "c"]);

  await page.click("approveSelected");
  assert.equal(page.ui.calls.at(-1)[1], catalogs.en.approveSelectedNone);
  assert.deepEqual(prompts, []);

  ticked = ["a", "b", "c"];
  await page.click("approveSelected");
  assert.deepEqual(prompts, [[catalogs.en.approveSelectedConfirm.replace("{{total}}", "3"), { confirmLabel: "Approve selected" }]]);
  assert.deepEqual(posts(), []);

  // One request failed and one email was not sent. The others still go through.
  agree = true;
  await page.click("approveSelected");
  assert.deepEqual(posts(), ["a", "b", "c"].map((id) => "/api/admin/waitlist/" + id + "/approve"));
  const [, message, { kind }] = page.ui.calls.findLast(([name]) => name === "toast");
  assert.equal(message, "Approved and emailed: 1. Approved without email: 1. Failed: 1.");
  assert.equal(kind, "warning");
  assert.equal(page.requests.filter(([method, url]) => method + " " + url === list).length, 2);

  // Without a pending request there is nothing to select.
  routes[list] = { data: { requests: [entry("d", "declined")] } };
  await page.click("tab:6");
  assert.ok(!root.innerHTML.includes("approveSelected") && !root.innerHTML.includes("data-request"));
});

test("a dialog with unsaved changes closes only after the person agrees", async () => {
  const prompts = [];
  let agree = false;
  const page = await dashboard({}, undefined, {}, { confirmDialog: async (text, options) => { prompts.push([text, { ...options }]); return agree; } });
  const modal = page.elements["#modal"], form = { dataset: { formState: "dirty" } };
  let closed = 0;
  Object.assign(modal, { querySelector: () => form, close: () => closed++, replaceChildren() {} });
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const event = (key) => ({ key, prevented: false, preventDefault() { this.prevented = true; } });

  await page.click("close");
  for (const [name, key] of [["oncancel"], ["onkeydown", "Escape"]]) {
    const leaving = event(key);
    modal[name](leaving);
    assert.ok(leaving.prevented, name);
    await settle();
  }
  assert.equal(closed, 0);
  assert.deepEqual(prompts, Array(3).fill([catalogs.en.discardChanges, { danger: true, confirmLabel: "Discard" }]));
  const typing = event("a");
  modal.onkeydown(typing);
  assert.equal(typing.prevented, false);

  // The browser closed the dialog by itself, so the form comes back with its edits.
  let shown = 0;
  modal.showModal = () => shown++;
  modal.onclose();
  assert.equal(shown, 1);

  agree = true;
  await page.click("close");
  assert.equal(closed, 1);
  form.dataset.formState = "clean";
  await page.click("close");
  modal.onclose();
  assert.deepEqual([closed, prompts.length, shown], [2, 4, 1]);
});

test("no page uses the browser's plain pop-ups", () => {
  for (const html of pages) assert.doesNotMatch(pageScript(html), /(?<![.\w])(?:window\.)?(?:confirm|prompt|alert)\(/);
});

test("every waitlist row can be deleted after confirmation", async () => {
  const entry = (id, status, extra) => ({ id, status, name: id, email: id + "@example.org", company: "", use_case: "", ...extra });
  const requests = [
    entry("a", "pending"), entry("b", "approved", { invite_code: "BLASTO-AAAA-BBBB" }),
    entry("c", "declined"), entry("d", "archived"),
  ];
  const list = "GET /api/admin/waitlist", remove = "DELETE /api/admin/waitlist/a";
  const routes = {
    [list]: { data: { requests } },
    [remove]: { data: { deleted: true } },
    "GET /api/admin/invites?page=1&page_size=25": { data: {
      invites: [], pagination: { page: 1, total: 0, total_pages: 1, has_prev: false, has_next: false },
    } },
  };
  const prompts = [];
  let agree = false;
  const page = await dashboard({}, undefined, routes, { confirmDialog: async (text, options) => { prompts.push([text, { ...options }]); return agree; } });
  const deletes = () => page.requests.filter(([method]) => method === "DELETE");
  await page.click("tab:6");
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
  assert.deepEqual(prompts, [[catalogs.en.confirmRequest, { danger: true, confirmLabel: "Delete" }]]);
  assert.equal(deletes().length, 0);

  agree = true;
  routes[list] = { data: { requests: requests.slice(1) } };
  await page.click("deleteSignup:a");
  assert.deepEqual(deletes(), [["DELETE", "/api/admin/waitlist/a", undefined]]);
  assert.ok(page.requests.some(([method, url]) => method === "GET" && url === "/api/admin/waitlist"));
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
  const page = await dashboard({ outbox: [] });
  const settings = catalogs.en.settings;
  const tab = page.elements["#header"]?.innerHTML ?? Object.values(page.elements).map((e) => e.innerHTML).join("");
  const act = [...tab.matchAll(/data-act="(tab:\d+)"[^>]*>([^<]*)/g)].find((match) => match[2].trim() === settings);
  assert.ok(act, "Settings is in the navigation");
  await page.click(act[1]);
  assert.match(page.elements["#root"].innerHTML, /data-theme-control|theme-control/);
  assert.match(page.elements["#root"].innerHTML, /<details class="pad section-line" id="outbox-history"><summary>/);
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
  await click("tab:8");
  const html = elements["#root"].innerHTML;
  assert.match(html, /INV-2028-123456/);
  assert.match(html, /&lt;order&gt;/);
  assert.match(html, /\$15.00/);
  assert.match(html, /invoice:i:mark-paid/);
  assert.doesNotMatch(html, /invoice:i:void|2028-03-02T/);
  const form = { isConnected: true, querySelector: () => ({}), fields: { tenant_id: "t", amount_cents: "15" } };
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

test("the Trust tab links to Blasto Core and does not repeat the Core console", async () => {
  const apps = switcherApps({}, new URL("https://admin.blasto.dev/"));
  const elements = {}, calls = [];
  const document = { documentElement: {}, querySelector: (selector) => elements[selector] ??= {} };
  await runInNewContext(pageScript(renderHtml("es", true, "", apps)), {
    document, navigator: {}, BlastoUI: blastoUi(),
    fetch: async (url, init) => {
      calls.push([init.method, url]);
      return { ok: true, json: async () => url === "/api/auth/session" ? { authenticated: true } : { tenants: [], licenses: [] } };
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
