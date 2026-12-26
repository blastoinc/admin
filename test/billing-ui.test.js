import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { AdminDO } = await import("../src/index.ts");
const { renderHtml } = await import("../src/ui.ts");
const { initialBilling, normalizeBilling } = await import("../src/billing.ts");
const {
  catalogs: { en, es },
} = await import("../src/i18n.ts");

function server() {
  const map = new Map();
  const kv = {
    get: (k) => structuredClone(map.get(k)),
    put: (k, v) => map.set(k, structuredClone(v)),
    delete: (k) => map.delete(k),
    list: ({ prefix }) => structuredClone([...map].filter(([k]) => k.startsWith(prefix)).reverse()),
  };
  const state = { storage: { transactionSync: (fn) => fn(), kv }, blockConcurrencyWhile: (fn) => fn() };
  let app = new AdminDO(state, { BLASTO_INVITE_SERVICE_SECRET: "test-only" }),
    cookie = "";
  async function request(path, { method = "GET", headers = {}, body } = {}) {
    const res = await app.fetch(
      new Request("https://admin.blasto.dev/api/" + path, {
        method, body, headers: {
          "Content-Type": "application/json",
          ...(path === "billing/catalog" ? { "X-Blasto-Service-Secret": "test-only" } : {}),
          ...headers, cookie,
        },
      }),
    );
    cookie = res.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return res;
  }
  async function api(path, body, status = 200, method = body ? "POST" : "GET", headers) {
    const res = await request(path, { method, headers, body: body && JSON.stringify(body) });
    const data = await res.json();
    assert.equal(res.status, status, path + " " + JSON.stringify(data));
    return data;
  }
  return {
    api, kv, request,
    setup: () => api("auth/setup", { username: "owner", password: "test password" }),
    restart: () => (app = new AdminDO(state, { BLASTO_INVITE_SERVICE_SECRET: "test-only" })),
  };
}
const decode = (s) =>
  s.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
// Reads form controls from rendered markup, like a browser would.
function controls(html) {
  const fields = [];
  for (const [part] of html.matchAll(/<fieldset>.*?<\/fieldset>|<input [^>]*>|<select [^>]*>.*?<\/select>/gs)) {
    const grouped = part.startsWith("<fieldset");
    for (const [tag, kind] of part.matchAll(/<(input|select) [^>]*>/g)) {
      const attr = (name) => decode(tag.match(new RegExp("\\s" + name + '="([^"]*)"'))?.[1] ?? "");
      const options = kind === "select" ? [...part.matchAll(/<option ([^>]*)>/g)].map((m) => m[1]) : [];
      const picked = options.find((x) => /\bselected\b/.test(x)) ?? options[0] ?? "";
      fields.push({
        name: attr("name"),
        type: kind === "select" ? "select-one" : attr("type"),
        value: kind === "select" ? decode(picked.match(/value="([^"]*)"/)?.[1] ?? "") : attr("value"),
        checked: /\schecked/.test(tag),
        closest: () => (grouped ? {} : null),
      });
    }
  }
  return fields;
}
class FakeFormData {
  constructor(form) {
    this.rows = form.elements
      .filter((x) => x.type !== "checkbox" || x.checked)
      .map((x) => [x.name, x.type === "checkbox" && !x.closest() ? "on" : x.value]);
  }
  get(k) { return this.rows.find((x) => x[0] === k)?.[1] ?? null; }
  getAll(k) { return this.rows.filter((x) => x[0] === k).map((x) => x[1]); }
  has(k) { return this.rows.some((x) => x[0] === k); }
  [Symbol.iterator]() { return this.rows[Symbol.iterator](); }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
async function dashboard(backend, lang = "en") {
  const elements = {};
  const modal = {
    innerHTML: "", open: false, output: {},
    showModal() {
      this.open = true;
      this.form = { isConnected: true, elements: controls(this.innerHTML), querySelector: (s) => (s === "output" ? modal.output : {}) };
    },
    close() { this.open = false; },
    replaceChildren() { this.innerHTML = ""; this.form = undefined; },
    querySelector: (s) => (s === "form" ? modal.form : modal.output),
  };
  elements["#modal"] = modal;
  const document = { documentElement: {}, querySelector: (id) => (elements[id] ??= {}) };
  await runInNewContext(pageScript(renderHtml(lang, true)), {
    document, navigator: {}, BlastoUI: blastoUi(), FormData: FakeFormData, clearTimeout,
    setTimeout: (fn) => setTimeout(fn, 0),
    confirm: () => true,
    fetch: (url, options) => backend.request(url.slice(5), options),
  });
  const click = async (act) => {
    await document.onclick({ target: { closest: () => ({ dataset: { act } }) } });
    await settle();
  };
  await click("tab:2");
  return {
    elements, modal, click,
    page: () => elements["#root"].innerHTML,
    field: (name) => modal.form.elements.find((x) => x.name === name),
    save: () => modal.form.onsubmit({ preventDefault() {} }),
    // Changes calculator inputs one at a time, as a visitor would.
    async calculate(changes) {
      const form = elements["#calculator"];
      for (const [name, value] of Object.entries(changes)) {
        const markup = elements["#root"].innerHTML.match(/<form id="calculator".*?<\/form>/s)[0];
        form.elements ??= controls(markup);
        const field = form.elements.find((x) => x.name === name);
        assert.ok(field, name);
        if (field.type !== "checkbox") field.value = value;
        else if (field.closest())
          for (const x of form.elements.filter((x) => x.name === name)) x.checked = value.includes(x.value);
        else field.checked = value;
        form.oninput();
        if (name === "tier")
          form.elements = [field, ...controls(elements["#calc-fields"].innerHTML)];
        if (name === "deal_code") {
          const next = controls(elements["#calc-fields"].innerHTML);
          const names = new Set(next.map((x) => x.name));
          const kept = form.elements.filter((x) => x.name === "tier" || names.has(x.name));
          for (const item of next)
            if (!kept.some((x) => x.name === item.name)) kept.push(item);
          form.elements = kept;
        }
      }
      await settle();
      return { html: elements["#calc-results"].innerHTML, error: elements["#calc-error"].textContent };
    },
  };
}

test("tier terms update partially, validate, persist and are audited", async () => {
  const { api, setup, restart, kv } = server();
  const put = (body, status = 200, headers) => api("admin/billing/tiers", body, status, "PUT", headers);
  await put({ team: { min_seats: 3 } }, 401);
  await setup();
  const before = await api("admin/billing");
  const saved = await put({
    team: { platform_fee_monthly_cents: 5900, worker_pack_size: 10 },
    enterprise: { annual_seat_cents: 72000, setup_fees: { standard: { cents: 800000 }, custom: { max_cents: 3000000 } } },
  });
  assert.equal(saved.id, "tiers");
  restart();
  const { tiers } = await api("billing/catalog");
  assert.equal(tiers.team.platform_fee_monthly_cents, 5900);
  assert.equal(tiers.team.platform_fee_annual_cents, 56640);
  assert.equal(tiers.team.worker_pack_size, 10);
  assert.equal(tiers.team.worker_pack_monthly_cents, 2500);
  assert.equal(tiers.enterprise.annual_seat_cents, 72000);
  assert.equal(tiers.enterprise.monthly_equivalent_cents, 6000);
  assert.equal(tiers.enterprise.setup_fees.standard.cents, 800000);
  assert.equal(tiers.enterprise.setup_fees.custom.min_cents, 1500000);
  assert.equal(tiers.enterprise.setup_fees.custom.max_cents, 3000000);
  assert.deepEqual(tiers.enterprise.volume_tiers, before.tiers.enterprise.volume_tiers);
  assert.equal(
    tiers.enterprise.setup_fees.custom.description, before.tiers.enterprise.setup_fees.custom.description,
  );
  const [event] = (await api("admin/audit")).audit;
  assert.deepEqual([event.action, event.id], ["PUT /api/admin/billing/tiers", "tiers"]);
  assert.ok(en[event.action] && es[event.action]);

  assert.equal(
    (await put({ enterprise: { monthly_equivalent_cents: 6100 } })).tiers.enterprise.annual_seat_cents, 73200,
  );
  const stored = kv.get("billing");
  for (const body of [
    {},
    { team: [] },
    { team: { platform_fee_monthly_cents: -1 } },
    { team: { platform_fee_monthly_cents: "4900" } },
    { team: { worker_pack_size: 0 } },
    { team: { min_seats: 101 } },
    { team: { products: [] } },
    { team: { constructor: 1 } },
    { team: { platform_fee_monthly_cents: 1 }, enterprise: { min_seats: 0 } },
    { enterprise: { volume_tiers: [] } },
    { enterprise: { min_annual_cents: null } },
    { enterprise: { annual_seat_cents: 72000, monthly_equivalent_cents: 5900 } },
    { enterprise: { setup_fees: { other: {} } } },
    { enterprise: { setup_fees: { standard: { description: "x" } } } },
    { enterprise: { setup_fees: { custom: { min_cents: 3000001 } } } },
  ])
    await put(body, 400);
  assert.deepEqual(kv.get("billing"), stored);
  const denied = await put({ team: { min_seats: 101 } }, 400, { "Accept-Language": "es" });
  assert.equal(denied.message, es["The minimum cannot exceed the maximum"]);
});

test("unchanged v2 records keep the default tiers", async () => {
  const { api, kv } = server();
  kv.put("billing", initialBilling());
  assert.deepEqual(normalizeBilling(kv.get("billing")), initialBilling());
  const { tiers, bundles } = await api("billing/catalog");
  assert.equal(tiers.team.platform_fee_annual_cents, 47040);
  assert.equal(tiers.enterprise.min_annual_cents, 1770000);
  assert.deepEqual(bundles.map((b) => b.fixed_monthly_cents), [3900, 5500, 6900]);
});

test("the billing page shows Solo and Team per-seat prices and tier terms", async () => {
  const backend = server();
  await backend.setup();
  const html = (await dashboard(backend)).page();
  for (const key of [
    "price.soloMonthly", "price.soloAnnual", "price.teamMonthly", "price.teamAnnual", "tiers.title", "tiers.edit",
    "calc.title", "calc.promo",
  ])
    assert.ok(html.includes(en[key]), key);
  const row = (id) => html.split("<tr").find((r) => r.includes(":" + id + '"'));
  for (const [id, solo, monthly, annual] of [
    ["pulse", "$19.00", "$15.00", "$144.00"],
    ["vibe", "$29.00", "$25.00", "$240.00"],
    ["bots", "$39.00", "$29.00", "$278.40"],
    ["builder", "$39.00", "$35.00", "$336.00"],
    ["operations", "$55.00", "$45.00", "$432.00"],
    ["complete", "$69.00", "$49.00", "$470.40"],
  ]) {
    assert.ok(row(id).includes('data-label="' + en["price.soloMonthly"] + '"><div class="cell">' + solo + '</div>'), id);
    assert.ok(row(id).includes('<span class="seat-price">' + monthly + " /seat/mo</span>"), id);
    assert.ok(row(id).includes('<span class="seat-price">' + annual + " /seat/yr</span>"), id);
  }
  for (const text of [
    "$49.00/mo ($470.40/yr)", "$25.00/mo ($240.00/yr)", "2 to 100", "$59.00 /seat/mo ($708.00 /seat/yr)",
    "25 seats or $17,700.00/yr", "101 to 250 seats: 10%", "501 or more seats: 20%", "$7,500.00",
    "$15,000.00 to $25,000.00",
  ])
    assert.ok(html.includes(text), text);
  assert.match(html, /<form id="calculator"[\s\S]*name="tier"[\s\S]*name="seats"[\s\S]*name="bundle_id"[\s\S]*name="interval"[\s\S]*name="packs"/);

  const spanish = (await dashboard(backend, "es")).page();
  for (const key of ["price.teamMonthly", "tiers.title", "calc.title", "calc.bundle"])
    assert.ok(spanish.includes(es[key]), key);
  const setup = initialBilling().tiers.enterprise.setup_fees;
  for (const { description } of [setup.standard, setup.custom]) {
    assert.ok(spanish.includes(es["default." + description]));
    assert.ok(!spanish.includes(description.replaceAll("&", "&amp;")));
  }
});

test("saving the bundle dialog keeps fixed prices and clearing one returns to computed pricing", async () => {
  const backend = server();
  await backend.setup();
  const ui = await dashboard(backend);
  // The form lists products in catalog order, so compare them sorted.
  const stored = () => {
    const bundle = backend.kv.get("billing").bundles.find((x) => x.id === "builder");
    return { ...bundle, products: bundle.products.sort() };
  };
  const original = initialBilling().bundles[0];
  const open = () => ui.click("edit:bundles:builder");
  const edit = async (values) => {
    await open();
    for (const [name, value] of Object.entries(values)) ui.field(name).value = value;
    await ui.save();
    assert.equal(ui.modal.open, false, ui.modal.output.textContent);
  };
  await open();
  assert.equal(ui.field("monthly_cents").value, "39.00");
  assert.equal(ui.field("team_monthly_cents").value, "35.00");
  await ui.save();
  assert.deepEqual(stored(), original);
  // The percentage alone does not reset prices that the form still shows.
  await edit({ bundle_discount_pct: "10" });
  assert.deepEqual(stored(), { ...original, bundle_discount_pct: 10 });
  await edit({ monthly_cents: "" });
  assert.deepEqual([stored().monthly_cents, stored().team_monthly_cents], [null, 3500]);
  // A computed price stays computed: the field is blank, not filled with the resolved amount.
  await open();
  assert.equal(ui.field("monthly_cents").value, "");
  await ui.save();
  assert.equal(stored().monthly_cents, null);
  await edit({ team_monthly_cents: "" });
  const c = await backend.api("billing/catalog");
  assert.equal(c.bundles[0].monthly_cents, 4320);
  assert.equal(c.tiers.team.bundles[0].monthly_cents, 3600);

  await ui.click("edit:products:vibe");
  assert.equal(ui.field("team_monthly_cents").value, "25.00");
  ui.field("team_monthly_cents").value = "";
  await ui.save();
  assert.equal((await backend.api("billing/catalog")).tiers.team.products[0].monthly_cents, 2900);

  await ui.click("tiers");
  ui.field("team.platform_fee_monthly_cents").value = "59.00";
  ui.field("enterprise.setup_fees.custom.max_cents").value = "30000.00";
  await ui.save();
  assert.equal(ui.modal.open, false, ui.modal.output.textContent);
  const expected = initialBilling().tiers;
  expected.team.platform_fee_monthly_cents = 5900;
  expected.enterprise.setup_fees.custom.max_cents = 3000000;
  assert.deepEqual(backend.kv.get("billing").tiers, expected);
  assert.ok(ui.page().includes("$59.00/mo"));
});

test("the calculator itemizes quotes for every tier and shows localized errors", async () => {
  const backend = server();
  await backend.setup();
  for (const [code, type, value] of [["SAVE", "percent_off", 10], ["FREE", "free_months", 2]])
    await backend.api("admin/billing/deals", { code, type, value });
  const ui = await dashboard(backend);
  const line = (html, key, values = {}) => {
    const label = en[key].replace(/{{(\w+)}}/g, (_, k) => values[k]);
    const found = html.split("<div").find((x) => x.includes("<dt>" + label));
    assert.ok(found, label);
    return found.match(/<dd>(.*?)<\/dd>/)[1];
  };
  let { html, error } = await ui.calculate({});
  assert.equal(error, "");
  assert.equal(line(html, "tiers.platformFee"), "$49.00/mo");
  assert.equal(line(html, "calc.seatsTotal", { n: 5 }), "$245.00/mo");
  assert.equal(line(html, "calc.workers"), "10");
  assert.ok(html.includes(en["calc.workersHelp"].replace("{{n}}", "2").replace("{{total}}", "12")));
  assert.equal(line(html, "calc.effective"), "$58.80 /seat/mo");
  assert.equal(line(html, "calc.recurring"), "$294.00/mo");
  assert.equal(line(html, "calc.yearMonthly"), "$3,528.00");

  ({ html } = await ui.calculate({ interval: "annual", packs: "1" }));
  assert.equal(line(html, "calc.recurring"), "$3,062.40/yr");
  assert.equal(line(html, "calc.equivalent"), "$255.20/mo");
  assert.equal(line(html, "calc.annualSavings"), "$765.60/yr");
  assert.equal(line(html, "calc.yearAnnual"), "$3,062.40");

  ({ html, error } = await ui.calculate({ deal_code: "save" }));
  assert.equal(html, "");
  assert.equal(error, en["Promo codes cannot stack on bundle and annual discounts without an override"]);
  assert.ok(ui.elements["#calc-fields"].innerHTML.includes(en["calc.override"]));
  ({ html, error } = await ui.calculate({ override: true }));
  assert.equal(error, "");
  assert.equal(line(html, "calc.promoSavings"), "$306.24");
  // Free months apply once instead of making every payment free.
  ({ html } = await ui.calculate({ interval: "monthly", packs: "0", deal_code: "free" }));
  assert.equal(line(html, "calc.recurring"), "$294.00/mo");
  assert.equal(line(html, "calc.yearMonthly"), "$2,940.00");

  ({ html } = await ui.calculate({ deal_code: "", seats: "500" }));
  assert.equal(line(html, "calc.billedSeats"), "100");
  ({ html } = await ui.calculate({ seats: "1" }));
  assert.equal(line(html, "calc.billedSeats"), "2");
  ({ error } = await ui.calculate({ bundle_id: "" }));
  assert.equal(error, en["Choose products"]);
  ({ html } = await ui.calculate({ products: ["vibe", "bots"] }));
  assert.equal(line(html, "tiers.seatPrice"), "$54.00 /seat/mo");

  ({ html } = await ui.calculate({ tier: "enterprise", seats: "10", setup_tier: "standard" }));
  assert.match(ui.elements["#calc-fields"].innerHTML, /<option value="monthly" disabled>/);
  assert.equal(line(html, "calc.billedSeats"), "25");
  assert.equal(line(html, "calc.recurring"), "$17,700.00/yr");
  assert.equal(line(html, "calc.setupFee"), "$7,500.00");
  assert.equal(line(html, "calc.yearAnnual"), "$25,200.00");
  ({ html } = await ui.calculate({ seats: "150", setup_tier: "custom", setup_amount: "20000" }));
  assert.equal(line(html, "tiers.volume"), "10%");
  assert.equal(line(html, "calc.yearAnnual"), "$115,580.00");
  ({ html, error } = await ui.calculate({ setup_amount: "100" }));
  assert.equal(html, "");
  assert.equal(error, "Enter a custom setup amount from $15,000.00 to $25,000.00.");

  // Enterprise terms do not leak into the other tiers.
  ({ html, error } = await ui.calculate({ tier: "solo", bundle_id: "complete" }));
  assert.equal(error, "");
  assert.equal(line(html, "calc.flat"), "$69.00/mo");
  assert.equal(line(html, "calc.workers"), "2");

  await ui.click("quote");
  ui.field("bundle_id").value = "builder";
  await ui.save();
  assert.ok(ui.elements["#estimate"].textContent.includes("$39.00"));
});

test("Team bundles report Team bundle discounts and Complete Bundle is capitalized", async () => {
  const { api, kv } = server();
  const c = await api("billing/catalog");
  assert.deepEqual(c.bundles.map((b) => b.bundle_discount_pct), [19, 19, 21]);
  assert.deepEqual(c.tiers.team.bundles.map((b) => [b.id, b.bundle_discount_pct]), [
    ["builder", 13],
    ["operations", 17],
    ["complete", 29],
  ]);
  assert.equal(c.bundles.find((b) => b.id === "complete").name, "Complete Bundle");
  assert.equal(c.tiers.team.bundles.find((b) => b.id === "complete").name, "Complete Bundle");
  assert.equal(en["default.Complete Bundle"], "Complete Bundle");

  // Records saved with the old default name are shown capitalized. A custom name stays.
  const stored = initialBilling();
  stored.bundles[2].name = "Complete bundle";
  kv.put("billing", stored);
  assert.equal((await api("billing/catalog")).bundles[2].name, "Complete Bundle");
  stored.bundles[2].name = "Complete suite";
  kv.put("billing", stored);
  assert.equal((await api("billing/catalog")).bundles[2].name, "Complete suite");
});
