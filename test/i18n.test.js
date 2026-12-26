import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, loadsScripts, pageScript } from "./page.js";

register("../scripts/loader.mjs", import.meta.url);
const {
  catalogs: { en, es },
} = await import("../src/i18n.ts");
const { normalizeLanguage, languageFromAcceptLanguage } =
  await import("../src/languages.ts");
const { formatDate, formatTime, formatDateTime, formatRelativeTime } =
  await import("../src/datetime.ts");
const { atTimeWord } = await import("../src/locale-format.ts");
const { catalog: billingCatalog, initialBilling } = await import("../src/billing.ts");
const { default: worker } = await import("../src/index.ts");
const { invoke } = await import("../src/blasto-runtime.ts");

test("English and Spanish catalogs have identical nonempty keys and placeholders", () => {
  const params = (value) =>
    Array.from(value.matchAll(/{{?\s*([\w.]+)\s*}}?/g), (m) => m[1]).sort();
  assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort());
  for (const key of Object.keys(en)) {
    assert.ok(key.trim() && en[key].trim() && es[key].trim(), key);
    assert.deepEqual(params(en[key]), params(es[key]), key);
    assert.doesNotMatch(en[key] + es[key], /\u2014/u, key);
  }
});

test("Spanish copy uses formal usted and excludes long dashes", () => {
  const informal =
    /(?<![\p{L}\p{N}_])(?:tú|tu|tus|ti|contigo|tuy[oa]s?|te|puedes|quieres|tienes|decides|necesitas|debes|sabes|haces|eliges|cambias|cambiáis|digas|puedas|quieras|tengas|hagas|necesites|suscribes|inténtalo|pruébalo)(?![\p{L}\p{N}_])/iu;
  const command =
    /(?:^|[.!?¡¿:·\n]|\s[yo]\s)\s*(?:empieza|comienza|crea|elige|configura|contacta|instala|abre|selecciona|escribe|haz|pon|revisa|guarda|pulsa|usa|vuelve|lee|descubre|conoce|conecta|cambia|añade|agrega|envía|ejecuta|conserva|toma|observa|espera|termina|ahorra|inicia|concede|deja|introduce|ingresa|indica|elimina|soluciona)(?![\p{L}\p{N}_])/iu;
  // Require a command cue for words also used in labels like "Prueba activa".
  const ambiguousCommand =
    /(?:^|[.!?¡¿:·\n]|\s[yo]\s)\s*(?:prueba|descarga|consulta|copia|activa)\s+(?:el|la|los|las|un|una|este|esta|estos|estas|su|sus|ahora|gratis|Blasto)(?![\p{L}\p{N}_])/iu;

  // The dashboard embeds the same catalog used by the API and email subjects.
  const copy = [...Object.entries(es), ["atTimeWord", atTimeWord("es")]];
  for (const [key, value] of copy) {
    const text = value.normalize().replace(/{{?\s*[\w.]+\s*}}?/g, " ");
    for (const pattern of [informal, command, ambiguousCommand])
      assert.doesNotMatch(text, pattern, key + " " + value);
    assert.doesNotMatch(value, /[\u2013\u2014]/u, key);
  }
});

test("invite mail copy in Blasto matches the English and Spanish catalogs", () => {
  for (const [lang, catalog] of [["en", en], ["es", es]]) {
    const mail = JSON.parse(invoke("inviteMail", JSON.stringify({
      language: lang, to: "guest@example.org", code: "BLASTO-TEST",
      url: "https://blasto.dev", expiry: "1 Jan 2027, 12:00",
    })));
    assert.equal(mail.subject, catalog.signupMailSubject);
    assert.ok(mail.text.startsWith(catalog.signupMailText
      .replace("{{code}}", "BLASTO-TEST")
      .replace("{{url}}", "https://blasto.dev")));
    assert.ok(mail.text.includes(catalog.signupMailExpiry.replace("{{expiry}}", "1 Jan 2027, 12:00")));
    assert.equal(JSON.parse(invoke("mailStatus", JSON.stringify({
      language: lang, attempted: true, delivery: "failed",
    }))).email_error, catalog.signupMailFailed);
  }
});

test("literal translation calls resolve and UI avoids English date shortcuts", () => {
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src, { recursive: true }).filter((f) =>
    /\.[jt]sx?$/.test(f),
  )) {
    const code = readFileSync(new URL(file, src), "utf8");
    for (const [, , key] of code.matchAll(
      /\bt\s*\(\s*(["'`])([^"'`]+)\1\s*(?=[,)])/g,
    )) {
      assert.ok(
        Object.hasOwn(en, key) && Object.hasOwn(es, key),
        file + " " + key,
      );
    }
    assert.doesNotMatch(
      code,
      /(?:toLocale(?:Date|Time)?String|Intl\.DateTimeFormat)\s*\(\s*["'`]en\b/i,
    );
    assert.doesNotMatch(
      code,
      /["'`](?:Jan(?:uary)?|Sun(?:day)?)["'`]\s*,\s*["'`](?:Feb(?:ruary)?|Mon(?:day)?)["'`]/i,
    );
    if (file === "ui.ts")
      assert.doesNotMatch(
        code,
        /toLocale(?:Date|Time)?String\s*\(|["']en-US["']/,
      );
  }
});

test("primary tags, weights, exclusions, unsupported languages and stable ties", () => {
  for (const tag of ["es-419", "ES", "es-MX"])
    assert.equal(normalizeLanguage(tag), "es");
  assert.equal(normalizeLanguage("en-GB"), "en");
  assert.equal(normalizeLanguage("fr"), null);
  assert.equal(languageFromAcceptLanguage("de, en;q=0.3, es-MX;q=0.9"), "es");
  assert.equal(languageFromAcceptLanguage("en;q=0, es;q=0, *"), null);
  assert.equal(languageFromAcceptLanguage("es;q=.7,en;q=.7"), "es");
  assert.equal(languageFromAcceptLanguage("es;Q=0.1,en"), "en");
});

test("localized dates and clocks preserve calendar and wall-clock inputs", () => {
  const instant = "2026-07-23T18:45:00Z";
  for (const [lang, locale] of [
    ["es", "es-ES"],
    ["en", "en-US"],
  ]) {
    const options = { dateStyle: "long", timeStyle: "short", timeZone: "UTC" };
    assert.equal(
      formatDateTime(instant, lang, options),
      new Intl.DateTimeFormat(locale, options).format(new Date(instant)),
    );
    assert.equal(
      formatDate("2026-07-23", lang, "long"),
      new Intl.DateTimeFormat(locale, {
        dateStyle: "long",
        timeZone: "UTC",
      }).format(new Date(instant)),
    );
    assert.equal(
      formatRelativeTime(Date.now() + 7200000, lang),
      new Intl.RelativeTimeFormat(locale).format(2, "hour"),
    );
  }
  assert.match(formatTime("18:45", "en"), /6:45\s*PM/);
  assert.equal(formatTime("18:45", "es"), "18:45");
  assert.notEqual(formatDateTime(instant, "en"), formatDateTime(instant, "es"));
  assert.equal(formatDate("invalid", "es"), "-");
});

const page = async (headers) =>
  (await worker.fetch(new Request("https://admin.blasto.dev/", { headers }))).text();
test("SSR, preference and dashboard switch update copy and trial timestamps", async () => {
  const headers = { "Accept-Language": "es-MX" };
  const html = await page(headers);
  assert.match(html, /<html lang="es" dir="ltr" data-module="admin" data-blasto-module="admin">/);
  assert.match(
    await page({ ...headers, cookie: "blasto_locale=en" }),
    /<html lang="en"/,
  );
  assert.match(await page({}), /<html lang="en"/);
  const elements = {};
  const document = {
    documentElement: {},
    querySelector: (id) => (elements[id] ??= {}),
  };
  const expires_at = "2026-07-23T18:45:00Z";
  const data = {
    "auth/session": { authenticated: true },
    "admin/overview": {},
    "admin/invites": { data: { invites: [{ code: "TEST", expires_at, max_uses: 1, uses_count: 0 }], pagination: { page: 1, page_size: 25, total: 1, total_pages: 1, has_prev: false, has_next: false } } },
    "admin/waitlist": { data: { requests: [{ name: "<visitor>", status: "pending" }] } },
    "admin/audit": {
      audit: [{ action: "license.extend", created_at: expires_at, id: "a" }],
    },
    "admin/codes": { codes: [{ plan: "trial", available: true, expires_at }] },
    "admin/outbox": { outbox: [{ status: "outbox", created_at: expires_at }] },
    "admin/billing": {
      ...billingCatalog(initialBilling(), true),
      deals: [{ type: "trial_extension", active: true, expires_at }],
    },
    "admin/tenants": { tenants: [{ id: "a", name: "Example" }] },
    "admin/licenses": {
      licenses: [
        { tenant_id: "a", plan: "trial", status: "active", expires_at },
      ],
    },
  };
  const fetch = async (url) => ({
    ok: true,
    json: async () => data[url.slice(5).split("?")[0]],
  });
  const loaded = [];
  await runInNewContext(pageScript(html), loadsScripts({
    BlastoUI: blastoUi(),
    document,
    fetch,
    navigator: {},
  }, loaded));
  assert.deepEqual(loaded, [], "a page starts with one language");
  for (const [lang, catalog] of [
    ["es", es],
    ["en", en],
  ]) {
    assert.equal(document.documentElement.lang, lang);
    assert.ok(elements["#root"].innerHTML.includes(catalog.dashboard));
    assert.ok(
      elements["#records"].innerHTML.includes(formatDateTime(expires_at, lang)),
    );
    assert.ok(elements["#records"].innerHTML.includes(catalog.suspend));
    const openTab = (i) =>
      document.onclick({
        target: { closest: () => ({ dataset: { act: "tab:" + i } }) },
      });
    for (const [index, label] of [
      catalog.copy,
      catalog.trial_extension,
      catalog["license.extend"],
      catalog.outbox,
    ].entries()) {
      await openTab(index + 1);
      assert.ok(elements["#root"].innerHTML.includes(label), label);
      assert.ok(
        elements["#root"].innerHTML.includes(formatDateTime(expires_at, lang)),
      );
    }
    await openTab(6);
    assert.ok(elements["#root"].innerHTML.includes(catalog.newInvite));
    assert.ok(elements["#root"].innerHTML.includes(formatDateTime(expires_at, lang)));
    assert.ok(elements["#root"].innerHTML.includes(catalog.previous));
    assert.ok(elements["#root"].innerHTML.includes(catalog.next));
    assert.ok(elements["#root"].innerHTML.includes(catalog.invitePage.replace("{{page}}", "1").replace("{{pages}}", "1")));
    assert.ok(elements["#root"].innerHTML.includes(catalog.inviteTotal.replace("{{total}}", "1")));
    assert.ok(elements["#root"].innerHTML.includes(catalog.approveInvite));
    assert.match(elements["#root"].innerHTML, /&lt;visitor&gt;/);
    await openTab(0);
    if (lang === "es") {
      await document.onchange({ target: { id: "language", value: "en" } });
      assert.match(document.cookie, /blasto_locale=en/);
      assert.deepEqual(loaded, ["copy-en.js"]);
    }
  }
});

test("device preference localizes first-time owner setup without an HTTP language", async () => {
  const html = await page({});
  const elements = {};
  const document = {
    documentElement: {},
    querySelector: (id) => (elements[id] ??= {}),
  };
  const fetch = async () => ({
    ok: true,
    json: async () => ({ setup_required: true }),
  });
  await runInNewContext(pageScript(html), loadsScripts({
    BlastoUI: blastoUi(),
    document,
    fetch,
    navigator: { languages: ["fr", "es-419"] },
  }));
  assert.equal(document.documentElement.lang, "es");
  assert.ok(elements["#root"].innerHTML.includes(es.setup));
  assert.match(elements["#root"].innerHTML, /English.*Español/);
});
