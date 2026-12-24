import { appSwitcherScript, appSwitcherStyles } from "./app-switcher-ui.ts";
import { catalogs } from "./i18n.ts";
import { trustScript, trustStyles } from "./trust-ui.ts";
import { timestampOptions } from "./datetime.ts";
import { INTL_LOCALES } from "./locale-format.ts";
import type { Language } from "./languages.ts";

export function renderHtml(language: Language, negotiated: boolean, siteKey = "") {
  return String.raw`<!doctype html>
<html lang="${language}" dir="ltr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Blasto Admin</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f7f6f2;
  --card: #fffefa;
  --accent: #ad4828;
  --ink: #272420;
  --muted: #706b61;
  --line: #e3dfd6;
  --good: #287154;
  --soft: color-mix(in srgb, var(--accent) 10%, var(--card));
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1f1e1d;
    --card: #282725;
    --accent: #f29a75;
    --ink: #f7f6f2;
    --muted: #bdb6aa;
    --line: #44413d;
    --good: #89d5ac;
  }
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font:
    14px/1.5 system-ui,
    sans-serif;
}
header,
.row,
nav,
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
header {
  border-bottom: 1px solid var(--line);
  background: var(--card);
  padding: 17px 5%;
  justify-content: space-between;
}
.brand {
  font-weight: 750;
  font-size: 19px;
  letter-spacing: -0.7px;
}
.brand svg {
  width: 34px;
  height: 34px;
  color: #ad4828;
}
nav {
  gap: 3px;
}
nav button {
  background: none;
  border-color: transparent;
  color: var(--muted);
}
nav .selected,
.tag {
  background: var(--soft);
  color: var(--accent);
}
main {
  width: min(1280px, 92%);
  margin: 44px auto;
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: 32px;
  letter-spacing: -1.4px;
}
h2 {
  font-size: 18px;
  letter-spacing: -0.45px;
}
small,
p,
.muted {
  color: var(--muted);
}
small {
  font-size: 12px;
  display: block;
}
button,
input,
select,
textarea {
  font: inherit;
  color: inherit;
  background: var(--card);
  border: 1px solid var(--line);
  padding: 10px 13px;
  border-radius: 8px;
  max-width: 100%;
}
button {
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}
button:hover {
  border-color: var(--accent);
  color: var(--accent);
}
button:disabled {
  opacity: 0.5;
}
.primary,
.primary:hover {
  color: var(--card);
  background: var(--accent);
  border-color: var(--accent);
}
.spread {
  justify-content: space-between;
}
.cards {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin: 28px 0;
}
article,
dialog,
.panel {
  border: 1px solid var(--line);
  background: var(--card);
  border-radius: 15px;
  box-shadow: 0 2px 4px #31170005;
}
article {
  padding: 21px;
}
article strong {
  font-size: 36px;
  letter-spacing: -1.5px;
  display: block;
  margin-top: 12px;
}
article svg {
  width: 32px;
  height: 32px;
  padding: 6px;
  border-radius: 9px;
  background: var(--soft);
  color: var(--accent);
}
.panel {
  overflow: hidden;
  margin: 20px 0;
}
.pad {
  padding: 20px 23px;
}
.scroll {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
  text-align: left;
}
td,
th {
  padding: 16px 20px;
  border-top: 1px solid var(--line);
}
th {
  font-size: 11px;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--muted);
  background: color-mix(in srgb, var(--bg) 65%, var(--card));
}
td button {
  padding: 6px 9px;
  font-size: 12px;
  margin: 2px;
}
.tag {
  font-size: 12px;
  display: inline-block;
  padding: 4px 10px;
  border-radius: 20px;
  font-weight: 600;
  text-transform: capitalize;
}
.active {
  color: var(--good);
  background: color-mix(in srgb, var(--good) 11%, var(--card));
}
.empty {
  text-align: center;
  padding: 56px 10px;
  border-top: 1px solid var(--line);
}
dialog,
.auth {
  width: min(440px, 92vw);
  padding: 28px;
  color: inherit;
}
dialog::backdrop {
  background: #21170d60;
  backdrop-filter: blur(3px);
}
.auth {
  margin: 12vh auto;
}
.auth h1 {
  margin-top: 28px;
}
label {
  display: block;
  margin: 15px 0;
  font-weight: 550;
  font-size: 13px;
}
input:not([type="checkbox"]),
select,
textarea {
  display: block;
  width: 100%;
  margin-top: 5px;
  font-weight: 400;
  font-size: 14px;
}
input[type="search"] {
  width: 255px;
  margin: 0;
}
input[type="checkbox"] {
  accent-color: var(--accent);
}
form button.primary {
  width: 100%;
  margin-top: 10px;
  padding: 12px;
}
pre,
code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
pre {
  background: var(--bg);
  padding: 14px;
}
output {
  color: var(--accent);
  display: block;
  margin-top: 10px;
}
#toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--ink);
  color: var(--bg);
  padding: 12px 22px;
  border-radius: 9px;
}
#toast:empty {
  display: none;
}
@media (max-width: 900px) {
  .cards {
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  nav {
    order: 3;
    width: 100%;
    flex-wrap: nowrap;
    overflow: auto;
    white-space: nowrap;
  }
  main {
    margin: 24px auto;
  }
  article {
    padding: 13px;
  }
  article svg {
    display: none;
  }
  .pad {
    padding: 15px;
  }
  .row {
    gap: 6px;
  }
  button {
    padding: 9px;
  }
  .cards {
    margin: 18px 0;
  }
}
.link {
  padding: 0;
  margin: 0;
  border: 0;
  font-size: 14px;
}
.link:hover {
  text-decoration: underline;
}
fieldset {
  border: 1px solid var(--line);
  border-radius: 8px;
  margin: 10px 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
fieldset label {
  margin: 4px;
}
summary {
  cursor: pointer;
}
dialog {
  max-height: 90vh;
}
nav button {
  white-space: nowrap;
}
#language { width: auto; margin: 0; cursor: pointer; }
.auth #language { margin: 12px 0; }
#estimate:empty { display: none; }
.cf-turnstile { margin: 12px 0; }
.auth-error {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin: 18px 0 8px;
  padding: 16px 18px;
  border: 3px solid #7f1d1d;
  border-radius: 12px;
  background: #b91c1c;
  color: #fff;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.35;
  box-shadow: 0 0 0 3px #fecaca;
}
.auth-error[hidden] { display: none; }
.auth-error svg {
  width: 28px;
  height: 28px;
  flex: 0 0 28px;
}
.auth-error strong,
.auth-error .auth-error-text,
.auth-error p,
.auth-error span {
  color: #fff;
}
.auth-error strong {
  display: block;
  font-size: 18px;
  font-weight: 800;
}
.auth-error .auth-error-text,
.auth-error p {
  display: block;
  margin: 6px 0 0;
  font-size: 16px;
  font-weight: 700;
}
.auth form output { display: none; }
.seat-price {
  display: inline-block;
  padding: 4px 10px;
  border-radius: 8px;
  background: var(--soft);
  color: var(--accent);
  font-size: 15px;
  font-weight: 750;
}
.prices td,
.prices th {
  padding: 14px 10px;
}
.prices td:first-child,
.prices th:first-child {
  padding-left: 23px;
}
.prices th,
.prices td:first-child {
  white-space: normal;
}
.prices .seat-price {
  padding: 4px 8px;
  font-size: 14px;
}
.pad.split {
  padding-top: 0;
}
.split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.box {
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 16px 18px;
}
.lines {
  margin: 8px 0 0;
}
.lines div {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  padding: 6px 0;
  border-top: 1px solid var(--line);
}
.lines dd {
  margin: 0;
  text-align: right;
  font-weight: 600;
}
.lines .total {
  color: var(--accent);
  font-size: 16px;
  font-weight: 750;
}
#calculator label:first-child {
  margin-top: 0;
}
#calculator [hidden] {
  display: none;
}
.calc-error {
  color: var(--accent);
  font-weight: 600;
}
@media (max-width: 900px) {
  .split {
    grid-template-columns: 1fr;
  }
}
${trustStyles}
${appSwitcherStyles}
</style>${siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script>' : ""}</head><body>
<div id="root"></div><dialog id="modal"></dialog><div role="status" id="toast"></div>
<script>
const $ = (s) => document.querySelector(s),
  root = $("#root"),
  modal = $("#modal");
const catalogs = ${JSON.stringify(catalogs).replaceAll("<", "\\u003c")};
const locales = ${JSON.stringify(INTL_LOCALES)};
let lang, locale, timestamp;
function t(key, values = {}) {
  const messages = catalogs[lang];
  if (!Object.hasOwn(messages, key)) return key;
  return messages[key].replace(/{{(\w+)}}/g, (_, name) => values[name]);
}
const catalogLabel = (value) => Object.hasOwn(catalogs.en, "default." + value)
  ? t("default." + value) : value;
function setLanguage(language) {
  lang = language;
  document.documentElement.lang = lang;
  document.documentElement.dir = "ltr";
  locale = locales[lang];
  timestamp = new Intl.DateTimeFormat(locale, ${JSON.stringify(timestampOptions)});
  updateLabels();
}
function switcher() {
  return '<select id="language" aria-label="' + t("language") + '">' +
    Object.keys(locales).map(k => '<option lang="' + k + '" value="' + k + '"' +
      (lang === k ? " selected" : "") + '>' + t(k) + '</option>').join("") + '</select>';
}
document.onchange = (event) => {
  if (event.target.id !== "language") return trustChange(event.target);
  setLanguage(event.target.value);
  document.cookie = "blasto_locale=" + lang + "; Path=/; Max-Age=31536000; SameSite=Lax";
  $("#toast").textContent = "";
  return display().catch((error) => {
    if (!security?.authenticated) showAuthError(errorText(error));
    else toast(t("requestFailed"));
  });
};
const adminIcon = '<svg width="20" height="20" aria-hidden="true" viewBox="0 0 36 36"><rect width="36" height="36" rx="10" fill="currentColor"/><path fill="#fffefa" d="M11 7h10a6 6 0 0 1 3 11 6 6 0 0 1-3 11H11l5-9h5a2 2 0 0 0 0-4h-5zm-2 9h5l-5 9z"/></svg>';
const brand = '<div class="brand">' + adminIcon + 'Blasto Admin</div>';
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
${appSwitcherScript}
function updateLabels() {
  names = {
    free_comp: t("free_comp"),
    trial: t("trial"),
    solo: t("solo"),
    pro: t("pro"),
    team: t("team"),
    enterprise: t("enterprise"),
  };
  tabs = [t("tenants"), t("codes"), t("billing"), t("audit"), t("settings"), t("updatesRecovery"), t("signupInvites"), t("waitlist"), t("trust.title")];
  labels = { products: t("productsTitle"), bundles: t("bundles"), deals: t("deals") };
}
let names, tabs, labels;
let current = 0,
  security,
  licenses = [],
  tenants = [],
  codes = [],
  timer,
  query = "",
  invitePage = 1;
function toast(s) {
  $("#toast").textContent = s;
  clearTimeout(timer);
  timer = setTimeout(() => ($("#toast").textContent = ""), 3500);
}
async function api(path, body, method, headers = {}, csv = false) {
  const r = await fetch("/api/" + path, {
    method: method || (body ? "POST" : "GET"),
    headers: { "Content-Type": "application/json", "Accept-Language": lang, ...headers },
    body: JSON.stringify(body),
  });
  if (r.ok && csv) return r.blob();
  const data = await r.json();
  if (!r.ok) {
    if ((r.status === 401 || r.status === 402) && security?.authenticated) clearApps();
    if (r.status === 401 && !data.code && security?.authenticated) location.reload();
    throw new ApiError(data.message || t("requestFailed"));
  }
  if ((body || method === "DELETE") &&
      (/^admin\/(tenants|licenses)(\/|$)/.test(path) || path === "recovery/rollback")) clearApps();
  return data;
}
const admin = (p, b, m) => api("admin/" + p, b, m);
const btn = (label, act, primary = false) =>
  '<button type="button" data-act="' +
  act +
  '" class="' +
  (primary ? "primary" : "") +
  '">' +
  label +
  "</button>";
const field = (label, name, type = "text", attrs = "required") =>
  "<label>" + label + '<input name="' + name + '" type="' + type + '" ' + attrs + "></label>";
const otp = () =>
  field(
    t("otp"),
    "code",
    "text",
    'required inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code"',
  );
const form = (body, label) =>
  "<form>" + body + '<output></output><button class="primary">' + label + "</button></form>";
class ApiError extends Error {}
function errorText(error) {
  if (error instanceof ApiError) return error.message;
  return error instanceof SyntaxError ? t("Invalid JSON") : t("requestFailed");
}
const authErrorIcon =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2 1 21h22L12 2zm1 14h-2v2h2v-2zm0-8h-2v6h2V8z"/></svg>';
function authErrorBanner() {
  return '<div id="login-error" class="auth-error" role="alert" aria-live="assertive" tabindex="-1" hidden>' +
    authErrorIcon + '<div><strong>' + t("loginFailed") + '</strong><p class="auth-error-text"></p></div></div>';
}
function showAuthError(message) {
  const banner = $("#login-error");
  if (!banner) {
    toast(message);
    return;
  }
  banner.hidden = false;
  const text = banner.querySelector?.(".auth-error-text");
  if (text) text.textContent = message;
  else banner.textContent = message;
  banner.scrollIntoView?.({ block: "center", inline: "nearest" });
  banner.focus?.();
}
function clearAuthError() {
  const banner = $("#login-error");
  if (!banner) return;
  banner.hidden = true;
  const text = banner.querySelector?.(".auth-error-text");
  if (text) text.textContent = "";
}
const turnstileSiteKey = ${JSON.stringify(siteKey)};
let turnstileId;
function resetTurnstile() {
  try {
    if (turnstileId !== undefined && window.turnstile) window.turnstile.reset(turnstileId);
  } catch {}
}
function mountTurnstile(form, action) {
  if (!turnstileSiteKey) return;
  const host = document.createElement("div");
  host.className = "cf-turnstile";
  host.dataset.sitekey = turnstileSiteKey;
  host.dataset.action = action;
  form.insertBefore(host, form.querySelector("button.primary"));
  const render = () => {
    turnstileId = window.turnstile.render(host, { sitekey: turnstileSiteKey, action });
  };
  if (window.turnstile) render();
  else document.querySelector('script[src*="turnstile"]').addEventListener("load", render, { once: true });
}
function submit(fn) {
  const f = modal.open ? modal.querySelector("form") : $("form");
  f.onsubmit = async (e) => {
    e.preventDefault();
    const button = f.querySelector(".primary");
    button.disabled = true;
    try {
      if (!modal.open) clearAuthError();
      await fn(Object.fromEntries(new FormData(f)));
    } catch (error) {
      if (!modal.open && $("#login-error")) showAuthError(errorText(error));
      else f.querySelector("output").textContent = errorText(error);
      resetTurnstile();
    } finally {
      button.disabled = false;
    }
  };
}
function show(title, body) {
  modal.innerHTML =
    '<div class="row spread"><h2>' + title + "</h2>" + btn(t("close"), "close") + "</div>" + body;
  modal.showModal();
}
async function start() {
  try {
    security = await api("auth/session");
    await display();
  } catch (error) {
    if (security?.authenticated) throw error;
    security ??= { authenticated: false, setup_required: false, totp_enabled: false, sso_enabled: false };
    try {
      await display();
    } catch {}
    showAuthError(errorText(error));
  }
}
async function display() {
  if (!security.authenticated && security.sso_enabled) {
    root.innerHTML =
      '<section class="panel auth">' +
      brand + switcher() +
      "<h1>" + t("login") + "</h1><p>" + t("ssoHelp") + "</p>" +
      authErrorBanner() +
      btn(t("ssoLogin"), "sso", true) +
      "</section>";
  } else if (!security.authenticated) {
    const setup = security.setup_required;
    root.innerHTML =
      '<section class="panel auth">' +
      brand + switcher() +
      "<h1>" +
      (setup ? t("setup") : t("login")) +
      "</h1><p>" +
      (setup
        ? t("setupHelp")
        : t("loginHelp")) +
      "</p>" +
      authErrorBanner() +
      form(
        field(t("username"), "username") +
          field(
            t("password"),
            "password",
            "password",
            'required minlength="12" maxlength="256" placeholder="' + t("length") + '" autocomplete="' +
              (setup ? "new" : "current") +
              '-password"',
          ) +
          (security.totp_enabled ? otp() : ""),
        setup ? t("createOwner") : t("login"),
      ) +
      "</section>";
    mountTurnstile($("form"), setup ? "setup" : "login");
    submit(async (b) => {
      b.totp = b.code;
      await api("auth/" + (setup ? "setup" : "login"), b);
      await start();
    });
  } else await render();
}
function date(value) {
  if (!value) return t("never");
  const instant = new Date(value);
  return Number.isFinite(instant.getTime()) ? timestamp.format(instant) : "-";
}
function localInput(value) {
  if (!value) return "";
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, -1);
}
const badge = (x) => '<span class="tag ' + esc(x) + '">' + esc(t(x)) + "</span>";
function table(headers, rows, empty) {
  return rows.length
    ? '<div class="scroll"><table><thead><tr>' +
        headers.map((x) => "<th>" + x + "</th>").join("") +
        "</tr></thead><tbody>" +
        rows.map((r) => "<tr>" + r.map((x) => "<td>" + x + "</td>").join("") + "</tr>").join("") +
        "</tbody></table></div>"
    : '<div class="empty muted">' + empty + "</div>";
}
function rows() {
  const entries = licenses
    .filter((l) => tenants.some((t) => t.id === l.tenant_id))
    .map((l) => [tenants.find((t) => t.id === l.tenant_id), l])
    .concat(tenants.filter((t) => !licenses.some((l) => l.tenant_id === t.id)).map((t) => [t, null]));
  $("#records").innerHTML = table(
    [t("tenant"), t("plan"), t("status"), t("expires"), t("actions")],
    entries
      .filter(([tenant, l]) =>
        [tenant.name, tenant.email, tenant.company, l?.plan, l?.status, names[l?.plan], t(l?.status || tenant.status), l?.id]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
      .map(([tenant, l]) => {
        const action = (label, a) => btn(label, a + ":" + l.id);
        return [
          '<button class="link" data-act="tenant:' +
            tenant.id +
            '">' +
            esc(tenant.name) +
            "</button><small>" +
            esc(tenant.email) +
            "</small>",
          l ? names[l.plan] : "-",
          badge(l?.status || tenant.status),
          l ? date(l.expires_at) : "-",
          l
            ? (l.plan === "trial" && ["active", "expired"].includes(l.status)
                ? action(t("days", { n: 14 }), "14") + action(t("days", { n: 30 }), "30")
                : "") +
              (l.status === "active" || l.status === "expired"
                ? action(t("suspend"), "suspended")
                : action(t("restore"), "active")) +
              (l.status !== "revoked" ? action(t("revoke"), "revoked") : "") +
              action(t("copyKey"), "key")
            : "-",
        ];
      }),
    query
      ? t("noMatches")
      : t("noLicenses"),
  );
}
async function render() {
  const tab = current, language = lang;
  const generation = ++trustGeneration;
  if (trustTimer) clearTimeout(trustTimer);
  let content = "",
    buttons = "";
  if (tab === 0) {
    const [k, tenantData, l] = await Promise.all([admin("overview"), admin("tenants"), admin("licenses")]);
    tenants = tenantData.tenants;
    licenses = l.licenses;
    buttons =
      btn(t("generate"), "invite") +
      btn(t("startTrial"), "trial") +
      btn(t("grant"), "free_comp", true);
    const stats = [
      [
        t("activeTenants"),
        k.active_tenants,
        "M3 21v-3a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v3M10 3a4 4 0 1 0 .01 0M17 4q6 3 0 7M19 14q4 1 3 7",
      ],
      [t("activeTrials"), k.active_trials, "M12 3a9 9 0 1 0 .01 0M12 7v5l4 2"],
      [
        t("freeLicenses"),
        k.comped_licenses,
        "M3 9h18v4H3zM5 13v8h14v-8M12 21V9C0 8 8-3 12 9c4-12 12-1 0 0",
      ],
      [t("expiring"), k.expiring_soon, "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M12 13v2m0 2v1"],
    ];
    content =
      '<div class="cards">' +
      stats
        .map(
          ([label, value, path]) =>
            '<article><div class="row spread muted">' +
            label +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
            path +
            '"/></svg></div><strong>' +
            value +
            "</strong></article>",
        )
        .join("") +
      '</div><section class="panel"><div class="row spread pad"><div class="row"><h2>' + t("tenants") + '</h2>' +
      btn(t("addTenant"), "tenant") +
      '</div><input aria-label="' + t("search") + '" type="search" placeholder="' + t("search") + '…" value="' +
      esc(query) +
      '"></div><div id="records"></div><label class="pad"><input id="send-extension" type="checkbox"> ' + t("sendExtension") + '</label></section>';
  } else if (tab === 1) {
    buttons = btn(t("generate"), "invite", true);
    codes = (await admin("codes")).codes;
    content = table(
      [t("code"), t("plan"), t("uses"), t("expires"), t("status"), t("actions")],
      codes.map((c) => [
        "<code>" + esc(c.code) + "</code><small>" + esc(c.notes) + "</small>",
        names[c.plan],
        c.redemptions_count + " / " + c.max_redemptions,
        date(c.expires_at),
        badge(c.available ? "active" : "inactive"),
        btn(t("copy"), "copy:" + c.id) + btn(t("delete"), "delete:" + c.id),
      ]),
      t("noCodes"),
    );
  } else if (tab === 6) {
    buttons = btn(t("newInvite"), "newInvite", true);
    const listed = (await admin("invites?page=" + invitePage + "&page_size=25")).data;
    const invites = listed.invites;
    const pagination = listed.pagination || {
      page: 1, page_size: 25, total: invites.length, total_pages: 1, has_prev: false, has_next: false,
    };
    if (pagination.total_pages && invitePage > pagination.total_pages) {
      invitePage = pagination.total_pages;
      return render();
    }
    const pages = Math.max(pagination.total_pages, 1);
    content = table(
      [t("code"), t("uses"), t("expires"), t("status"), t("actions")],
      invites.map(c => {
        const status = c.revoked_at ? "revoked"
          : Date.parse(c.expires_at) <= Date.now() ? "expired"
          : c.uses_count >= c.max_uses ? "exhausted" : "active";
        return [
          "<code>" + esc(c.code) + "</code><small>" + esc(c.email || "") +
            (c.email && c.note ? " · " : "") + esc(c.note) + "</small>",
          c.uses_count + " / " + c.max_uses, date(c.expires_at), badge(status),
          btn(t("copy"), "copySignup") +
            (c.revoked_at ? "" : btn(t("revoke"), "revokeSignup:" + c.id)),
        ];
      }), t("noInvites"),
    ) + '<div class="row spread pad"><span class="muted">' +
      t("invitePage", { page: pagination.page, pages }) + " · " +
      t("inviteTotal", { total: pagination.total }) +
      '</span><div class="row">' +
      '<button type="button" data-act="invitePrev"' + (pagination.has_prev ? "" : " disabled") + ">" +
      t("previous") + "</button>" +
      '<button type="button" data-act="inviteNext"' + (pagination.has_next ? "" : " disabled") + ">" +
      t("next") + "</button></div></div>";
  } else if (tab === 7) {
    const { requests } = (await admin("waitlist")).data;
    content = table(
      [t("name"), t("email"), t("company"), t("useCase"), t("status"), t("actions")],
      requests.map(r => [
        esc(r.name), esc(r.email), esc(r.company), esc(r.use_case), badge(r.status),
        r.status === "pending"
          ? btn(t("approveInvite"), "approveSignup:" + r.id, true) + btn(t("decline"), "declineSignup:" + r.id)
          : r.invite_code ? "<code>" + esc(r.invite_code) + "</code>" + btn(t("copy"), "copySignup") : "",
      ]), t("noRequests"),
    );
  } else if (tab === 2) {
    billing = await admin("billing");
    content = billingPage();
  } else if (tab === 3) {
    content = table(
      [t("when"), t("event"), t("target")],
      (await admin("audit")).audit.map((e) => [
        date(e.created_at),
        esc(t(e.action.replace(/^(PATCH|DELETE) (.+)\/[^/]+$/, "$1 $2"))),
        esc(e.id),
      ]),
      t("noEvents"),
    );
  } else if (tab === 5) {
    const [status, updates, history] = await Promise.all([
      api("migrations/status"), api("updates/components"), api("recovery/snapshots"),
    ]);
    const watch = status.watchdog;
    buttons = status.safe_mode
      ? btn(t("validateResume"), "resume", true)
      : btn(t("createSnapshot"), "snapshot", true);
    function snapshotLabel(label) {
      const match = /^Before schema v(\d+)$/.exec(label);
      return match ? t("beforeSchema", { version: match[1] }) : catalogLabel(label);
    }
    content =
      '<div class="pad"><h2>' + t("adminSchema", { version: status.schema_version }) +
      '</h2><p>' + t("watchdog") + " · " + badge(status.safe_mode ? "safe_mode" : "monitoring") +
      " · " + t("rollbackThreshold", { count: watch.threshold, minutes: watch.window_ms / 60000 }) + "</p>" +
      (status.safe_mode ? "<p>" + t("writesPaused", { reason: esc(t(status.recovery_status)) }) + "</p>" : "") +
      '</div><h2 class="pad">' + t("componentUpdates") + '</h2>' +
      table([t("component"), t("health"), t("rollout"), t("recentCrashes")],
        updates.components.map(c => [esc(c.component), badge(c.health), esc(t(c.rollout_status)), c.crashes]), t("noReports")) +
      '<h2 class="pad">' + t("snapshots") + '</h2>' +
      table([t("snapshot"), t("created"), t("schema"), t("restore")],
        history.snapshots.map(s => [esc(snapshotLabel(s.label)) + (s.is_last_known_good ? " · " + t("lastGood") : ""),
          date(s.created_at), s.schema_version, btn(t("rollback"), "rollback:" + esc(s.id))]), t("noSnapshots")) +
      '<h2 class="pad">' + t("migrationHistory") + '</h2>' +
      table([t("version"), t("migration"), t("applied"), t("status")],
        status.migrations.map(m => [m.version, esc(t(m.name)), date(m.applied_at), badge(m.status)]), t("noMigrations"));
  } else if (tab === 8) {
    content = await trustPage(generation);
  } else {
    const outbox =
      (await admin("outbox")).outbox
        .map(
          (m) =>
            '<details class="pad"><summary>' +
            esc(m.subject) +
            " · " +
            esc(m.to) +
            " · " +
            date(m.created_at) +
            " · " +
            esc(t(m.status)) +
            "</summary><pre>" +
            esc(m.text) +
            "</pre></details>",
        )
        .join("") || '<div class="empty">' + t("emptyOutbox") + '</div>';
    content =
      '<div class="pad">' +
      (security.sso_enabled
        ? '<h2>' + t("ssoAccount", { user: esc(security.user?.username || security.user?.email || "-") }) +
          '</h2><p>' + t("ssoAccountHelp") + '</p>'
        : '<h2>' + t("twoFactor") + '</h2><p>' + t("factorHelp") + '</p><br>' +
          btn(security.totp_enabled ? t("disable") : t("configure"), "totp", true)) +
      '</div><h2 class="pad">' + t("outboxTitle") + '</h2>' +
      outbox;
  }
  if (tab !== current || language !== lang || generation !== trustGeneration) return;
  root.innerHTML =
    "<header>" +
    '<div id="apps">' + staticMark + '</div>' +
    "<nav>" +
    tabs
      .map(
        (x, i) =>
          '<button class="' +
          (i === tab ? "selected" : "") +
          '" data-act="tab:' +
          i +
          '">' +
          x +
          "</button>",
      )
      .join("") +
    "</nav>" + switcher() +
    btn(t("logout"), "logout") +
    '</header><main><div class="row spread"><div><small>' + t("workspace") + '</small><h1>' +
    (tab ? tabs[tab] : t("dashboard")) +
    '</h1></div><div class="row">' +
    buttons +
    "</div></div>" +
    (tab ? '<section class="panel">' + content + "</section>" : content) +
    "</main>";
  mountApps();
  if (tab === 2) mountCalculator();
  if (tab === 8 && trustFlags) await refreshTrust();
  if (!tab) {
    rows();
    $("input[type=search]").oninput = (e) => {
      query = e.target.value;
      rows();
    };
  }
}
function issue(mode) {
  const invite = mode === "invite",
    trial = mode === "trial";
  const title = invite ? t("generate") : trial ? t("startTrial") : t("grant");
  const fields =
    '<label>' + t("plan") + '<select name="plan">' +
    Object.entries(names)
      .map(
        ([k, v]) =>
          '<option value="' + k + '" ' + (mode === k ? "selected" : "") + ">" + v + "</option>",
      )
      .join("") +
    "</select></label>" +
    field(
      invite ? t("recipient") : t("tenantEmail"),
      "email",
      "email",
      invite ? "" : "required",
    ) +
    (invite
      ? field(t("maxUses"), "max_redemptions", "number", 'required min="1" value="1"') +
        field(t("notes"), "notes", "text", "")
      : field(t("name"), "name", "text", "") + field(t("company"), "company", "text", "")) +
    field(
      t("duration"),
      "duration_days",
      "number",
      'min="1" placeholder="' + t("durationHint") + '"',
    ) +
    field(
      invite ? t("codeExpiry") : t("licenseExpiry"),
      "expires_at",
      "datetime-local",
      "",
    ) +
    '<details><summary>' + t("customize") + '</summary><label>' + t("overrides") + '<textarea name="entitlements" rows="3" placeholder=\'{"max_users": 5}\'></textarea></label></details><label><input type="checkbox" name="send_email"> ' + t("send") + '</label>';
  show(title, form(fields, invite ? t("generateCode") : t("issue")));
  submit(async (b) => {
    for (const k of Object.keys(b)) if (!b[k]) delete b[k];
    for (const k of ["duration_days", "max_redemptions"]) if (b[k]) b[k] = Number(b[k]);
    if (b.expires_at) b.expires_at = new Date(b.expires_at).toISOString();
    if (b.entitlements) b.entitlements = JSON.parse(b.entitlements);
    b.send_email = !!b.send_email;
    const r = await admin(invite ? "codes" : "licenses", b);
    modal.close();
    current = invite ? 1 : 0;
    query = "";
    await render();
    toast(
      (invite ? t("generated") : t("issued")) + (r.delivery ? " · " + t("delivery", { status: t(r.delivery) }) : ""),
    );
  });
}
let billing;
const money = (n) =>
  n === null
    ? "-"
    : new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(n / 100);

const seatPrice = (key, cents) => '<span class="seat-price">' + t(key, { price: money(cents) }) + "</span>";
// Each line is [label, value, note, emphasized]. Values are escaped by the caller.
const lines = (items) =>
  '<dl class="lines">' +
  items
    .map(
      ([label, value, note, total]) =>
        "<div" + (total ? ' class="total"' : "") + "><dt>" + label + (note ? "<small>" + note + "</small>" : "") +
        "</dt><dd>" + value + "</dd></div>",
    )
    .join("") +
  "</dl>";
const perMonth = (cents) => t("price.monthly", { price: money(cents) });
const perYear = (cents) => t("price.annual", { price: money(cents) });
function tierSummary() {
  const { team, enterprise } = billing.tiers,
    { standard, custom } = enterprise.setup_fees;
  return (
    '<div class="pad row spread"><h2>' + t("tiers.title") + "</h2>" + btn(t("tiers.edit"), "tiers") +
    '</div><div class="pad split"><div class="box"><h2>' + t("team") + "</h2>" +
    lines([
      [t("tiers.platformFee"), perMonth(team.platform_fee_monthly_cents) + " (" + perYear(team.platform_fee_annual_cents) + ")"],
      [t("tiers.platformWorkers"), team.platform_included_workers],
      [t("tiers.seatWorkers"), team.included_workers_per_seat],
      [
        t("tiers.packs", { n: team.worker_pack_size }),
        perMonth(team.worker_pack_monthly_cents) + " (" + perYear(team.worker_pack_annual_cents) + ")",
      ],
      [t("tiers.seats"), t("tiers.range", { min: team.min_seats, max: team.max_seats })],
    ]) +
    '</div><div class="box"><h2>' + t("enterprise") + "</h2>" +
    lines([
      [
        t("tiers.seatPrice"),
        t("price.seatMonthly", { price: money(enterprise.monthly_equivalent_cents) }) +
          " (" + t("price.seatAnnual", { price: money(enterprise.annual_seat_cents) }) + ")",
        t("tiers.annualOnly"),
      ],
      [
        t("tiers.minimum"),
        t("tiers.minimumValue", { seats: enterprise.min_seats, amount: money(enterprise.min_annual_cents) }),
      ],
      [t("tiers.billedSeatWorkers"), enterprise.included_workers_per_seat],
      [t("tiers.packs", { n: enterprise.worker_pack_size }), perYear(enterprise.worker_pack_annual_cents)],
      [
        t("tiers.volume"),
        enterprise.volume_tiers
          .map((v) =>
            t(v.max_seats === null ? "tiers.volumeOpen" : "tiers.volumeRange", {
              min: v.min_seats, max: v.max_seats, pct: v.discount_pct,
            }),
          )
          .join("<br>"),
      ],
      [t("tiers.setupStandard"), money(standard.cents), esc(catalogLabel(standard.description))],
      [
        t("tiers.setupCustom"),
        t("tiers.range", { min: money(custom.min_cents), max: money(custom.max_cents) }),
        esc(catalogLabel(custom.description)),
      ],
    ]) +
    "</div></div>"
  );
}
// Calculator inputs survive page renders, price edits and language changes.
const calc = {
  tier: "team", seats: { team: 5, enterprise: 25 }, bundle_id: "complete", products: [], interval: "monthly",
  packs: 0, setup_tier: "none", setup_amount: "", deal_code: "", override: false,
};
let calcTimer, calcRun = 0;
function calcSeats() {
  const { min_seats, max_seats = 100000 } = billing.tiers[calc.tier];
  return Math.min(max_seats, Math.max(min_seats, Math.trunc(Number(calc.seats[calc.tier])) || min_seats));
}
const picker = (label, name, options, value) =>
  "<label>" + label + '<select name="' + name + '">' +
  options
    .map(
      ([id, text, disabled]) =>
        '<option value="' + esc(id) + '"' + (id === value ? " selected" : "") + (disabled ? " disabled" : "") + ">" +
        text + "</option>",
    )
    .join("") +
  "</select></label>";
function calcFields() {
  const enterprise = calc.tier === "enterprise",
    solo = calc.tier === "solo",
    plan = billing.tiers[calc.tier];
  if (!billing.bundles.some((x) => x.id === calc.bundle_id)) calc.bundle_id = "";
  let fields = "";
  if (!solo)
    fields += input(
      t("tiers.seats"), "seats", calcSeats(), "number",
      'required min="' + plan.min_seats + '" max="' + (plan.max_seats ?? 100000) + '"',
    );
  if (enterprise) fields += "<p>" + t("calc.enterpriseBundle") + "</p>";
  else
    fields +=
      picker(
        t("calc.bundle"), "bundle_id",
        [...billing.bundles.map((x) => [x.id, esc(catalogLabel(x.name))]), ["", t("calc.individual")]],
        calc.bundle_id,
      ) +
      '<div id="calc-products"' + (calc.bundle_id ? " hidden" : "") + ">" +
      choices(t("products"), "products", billing.products.map((x) => x.id), calc.products) + "</div>";
  fields += picker(
    t("interval"), "interval",
    [
      ["monthly", t("monthly"), enterprise],
      ["annual", enterprise ? t("tiers.annualOnly") : t("calc.annual", { pct: billing.policy.annual_discount_pct })],
    ],
    enterprise ? "annual" : calc.interval,
  );
  if (!solo) fields += number(t("tiers.packs", { n: plan.worker_pack_size }), "packs", calc.packs, false);
  if (enterprise) {
    const { standard, custom } = plan.setup_fees,
      min = custom.min_cents / 100,
      max = custom.max_cents / 100;
    fields +=
      picker(
        t("calc.setup"), "setup_tier",
        [
          ["none", t("calc.none")],
          ["standard", t("calc.standard", { price: money(standard.cents) })],
          ["custom", t("calc.custom", { min: money(custom.min_cents), max: money(custom.max_cents) })],
        ],
        calc.setup_tier,
      ) +
      '<div id="calc-setup"' + (calc.setup_tier === "custom" ? "" : " hidden") + ">" +
      input(
        t("calc.setupAmount"), "setup_amount", calc.setup_amount || min, "number",
        'step="0.01" min="' + min + '" max="' + max + '"',
      ) + "</div>";
  }
  return (
    fields + input(t("calc.promo"), "deal_code", calc.deal_code, "text", 'maxlength="80" autocomplete="off"') +
    toggle(t("calc.override"), "override", calc.override)
  );
}
function calculator() {
  return (
    '<div class="pad"><h2>' + t("calc.title") + "</h2><p>" + t("calc.help") +
    '</p></div><div class="pad split"><form id="calculator" class="box" novalidate>' +
    picker(t("calc.tier"), "tier", ["solo", "team", "enterprise"].map((x) => [x, names[x]]), calc.tier) +
    '<div id="calc-fields">' + calcFields() +
    '</div></form><div class="box"><h2>' + t("quote") +
    '</h2><p id="calc-error" class="calc-error" role="alert"></p><div id="calc-results" aria-live="polite"></div></div></div>'
  );
}
function readCalculator(form) {
  const data = new FormData(form),
    tier = data.get("tier");
  if (tier !== calc.tier) {
    calc.tier = tier;
    $("#calc-fields").innerHTML = calcFields();
    return;
  }
  if (data.has("seats")) calc.seats[tier] = data.get("seats");
  for (const k of ["packs", "setup_tier", "setup_amount", "deal_code"]) if (data.has(k)) calc[k] = data.get(k);
  calc.override = data.has("override");
  if (tier === "enterprise") $("#calc-setup").hidden = calc.setup_tier !== "custom";
  else {
    calc.interval = data.get("interval");
    calc.bundle_id = data.get("bundle_id");
    calc.products = data.getAll("products");
    $("#calc-products").hidden = !!calc.bundle_id;
  }
}
function calcRequest() {
  const { tier } = calc,
    enterprise = tier === "enterprise",
    body = { tier, interval: enterprise ? "annual" : calc.interval };
  if (!enterprise) {
    if (calc.bundle_id) body.bundle_id = calc.bundle_id;
    else body.products = calc.products;
  }
  if (tier !== "solo") {
    body.seats = calcSeats();
    body.extra_worker_packs = Number(calc.packs);
  }
  if (enterprise) {
    body.setup_tier = calc.setup_tier;
    if (calc.setup_tier === "custom") {
      const { min_cents, max_cents } = billing.tiers.enterprise.setup_fees.custom;
      body.setup_cents = calc.setup_amount === "" ? min_cents : Math.round(Number(calc.setup_amount) * 100);
      if (!(body.setup_cents >= min_cents && body.setup_cents <= max_cents))
        throw new ApiError(t("calc.setupRange", { min: money(min_cents), max: money(max_cents) }));
    }
  }
  if (calc.deal_code.trim()) {
    body.deal_code = calc.deal_code.trim();
    body.override_stacking = calc.override;
  }
  return body;
}
// monthly is the same quote billed monthly without a promo. It shows what annual billing saves.
function calcResults(body, q, monthly) {
  const annual = q.interval === "annual",
    team = q.tier === "team",
    enterprise = q.tier === "enterprise",
    per = annual ? perYear : perMonth,
    deal = body.deal_code && billing.deals.find((x) => x.code === body.deal_code.toUpperCase()),
    // Free months are used up once, so they never lower the recurring price.
    once = deal?.type === "free_months",
    recurring = once ? q.subtotal_cents : q.total_cents,
    equivalent = annual ? recurring / 12 : recurring,
    seats = q.billed_seats ?? q.seats ?? billing.tiers.solo.max_users,
    workers = q.included_workers ?? billing.tiers.solo.included_workers,
    setup = q.setup_cents ?? 0,
    yearOne = q.first_year_total_cents ?? (setup +
      (annual ? q.total_cents : recurring * (once ? 12 - Math.min(12, deal.value) : 12)));
  const items = [];
  if (team) items.push([t("tiers.platformFee"), per(q.platform_fee_cents)]);
  if (team || enterprise) {
    items.push([
      t("tiers.seatPrice"),
      t(annual ? "price.seatAnnual" : "price.seatMonthly", { price: money(q.seat_unit_cents) }),
    ]);
    if (enterprise) items.push([t("tiers.volume"), percent(q.volume_discount_pct)]);
    items.push(
      [t("calc.billedSeats"), seats],
      [t("calc.seatsTotal", { n: seats }), per(q.seats_total_cents)],
      [t("calc.packsTotal", { n: q.extra_worker_packs }), per(q.worker_packs_cents)],
    );
  } else items.push([t("calc.flat"), per(q.subtotal_cents)]);
  items.push([t("calc.setupFee"), money(setup)]);
  if (monthly) items.push([t("calc.annualSavings"), perYear(monthly.subtotal_cents * 12 - q.subtotal_cents)]);
  items.push([t("calc.promoSavings"), money(q.discount_cents)]);
  if (deal?.type === "trial_extension") items.push([t("calc.trialDays"), q.trial_days]);
  items.push(
    [
      t("calc.workers"), workers,
      team && t("calc.workersHelp", { n: billing.tiers.team.platform_included_workers, total: q.total_included_workers }),
    ],
    [t("calc.effective"), t("price.seatMonthly", { price: money(equivalent / seats) })],
    [t("calc.recurring"), per(recurring), "", true],
    [t("calc.equivalent"), perMonth(equivalent)],
    [
      t(annual ? "calc.yearAnnual" : "calc.yearMonthly"), money(yearOne),
      once ? t("calc.promoOnce") : !annual && q.discount_cents ? t("calc.promoRepeats") : "", true,
    ],
  );
  return lines(items);
}
async function updateCalculator() {
  const run = ++calcRun,
    results = $("#calc-results"),
    message = $("#calc-error");
  let html = "", error = "";
  try {
    const body = calcRequest(),
      compare = body.interval === "annual" && body.tier !== "enterprise";
    const [q, monthly] = await Promise.all([
      admin("billing/quote", body),
      compare && admin("billing/quote", { ...body, interval: "monthly", deal_code: undefined }),
    ]);
    html = calcResults(body, q, monthly);
  } catch (e) {
    error = errorText(e);
  }
  // A newer change already asked for another quote.
  if (run !== calcRun) return;
  results.innerHTML = html;
  message.textContent = error;
}
function mountCalculator() {
  const form = $("#calculator");
  form.oninput = () => {
    readCalculator(form);
    calcRun++;
    if (calcTimer) clearTimeout(calcTimer);
    calcTimer = setTimeout(updateCalculator, 250);
  };
  // Correct the visible seat count once typing ends.
  form.onchange = (e) => {
    if (e.target.name === "seats") e.target.value = calcSeats();
  };
  form.onsubmit = (e) => e.preventDefault();
  return updateCalculator();
}
function billingPage() {
  const p = billing.policy;
  return (
    '<div class="pad row spread"><div><h2>' + t("pricing") + '</h2><p>' + t("pricingHelp", { pct: p.annual_discount_pct }) + '</p></div><div class="row">' +
    btn(t("policy"), "policy") +
    btn(t("quote"), "quote", true) +
    "</div></div>" +
    tierSummary() +
    Object.keys(labels)
      .map((kind) => {
        const deal = kind === "deals",
          team = billing.tiers.team[kind];
        return (
          (deal ? calculator() : "") +
          '<div class="pad row spread"><h2>' +
          labels[kind] +
          "</h2>" +
          btn("＋ " + t("add." + kind), "edit:" + kind) +
          '</div><div class="' + (deal ? "" : "prices") + '">' +
          table(
            deal
              ? [t("code"), t("offer"), t("uses"), t("expires"), t("status"), t("actions")]
              : [
                  t("name"), t("sku"), t("price.soloMonthly"), t("price.soloAnnual"),
                  t("price.teamMonthly"), t("price.teamAnnual"), t("discount"), t("actions"),
                ],
            billing[kind].map((x) => {
              const seat = team?.find((row) => row.id === x.id);
              const actions =
                btn(t("edit"), "edit:" + kind + ":" + x.id) + btn(t("delete"), "remove:" + kind + ":" + x.id);
              return deal
                ? [
                    esc(x.code),
                    esc(t(x.type)) + " " + (x.value || ""),
                    x.redemptions_count + " / " + (x.max_redemptions ?? "∞"),
                    date(x.expires_at),
                    badge(x.active ? "active" : "inactive"),
                    actions,
                  ]
                : [
                    "<b>" + esc(catalogLabel(x.name)) + "</b><small>" + esc(catalogLabel(x.description)) + "</small>",
                    esc(x.products?.join(" + ") || x.id),
                    money(x.monthly_cents),
                    money(x.annual_cents),
                    seatPrice("price.seatMonthly", seat.monthly_cents),
                    seatPrice("price.seatAnnual", seat.annual_cents),
                    (x.bundle_discount_pct ?? x.effective_annual_discount_pct) +
                      (x.products ? t("bundlePct") : t("annualPct")),
                    actions,
                  ];
            }),
            t("empty." + kind),
          ) + "</div>"
        );
      })
      .join("")
  );
}
const input = (label, k, v = "", type = "text", extra = "required") =>
  field(label, k, type, extra + ' value="' + esc(v) + '"');
const number = (label, k, v, required = true) =>
  input(label, k, v ?? "", "number", 'min="0" ' + (required ? "required" : ""));
const toggle = (label, k, v) =>
  '<label><input type="checkbox" name="' + k + '" ' + (v ? "checked" : "") + "> " + label + "</label>";
const select = (label, k, opts, v) =>
  "<label>" +
  label +
  '<select name="' +
  k +
  '">' +
  opts
    .map(
      (x) =>
        "<option " +
        (v === x ? "selected" : "") +
        ' value="' +
        esc(x) +
        '">' +
        esc(k === "bundle_id" ? x : t(x)) +
        "</option>",
    )
    .join("") +
  "</select></label>";
const choices = (label, k, opts, v = []) =>
  "<fieldset><legend>" +
  label +
  "</legend>" +
  opts
    .map(
      (x) =>
        '<label><input type="checkbox" name="' +
        k +
        '" value="' +
        esc(x) +
        '" ' +
        (v.includes(x) ? "checked" : "") +
        "> " +
        esc(x) +
        "</label>",
    )
    .join("") +
  "</fieldset>";
function billingDialog(act, kind, id) {
  const p = billing.policy,
    o = p.overage_policy,
    r = p.refund_cancellation_policy;
  const skus = billing.products.map((x) => x.id),
    bundles = billing.bundles.map((x) => x.id);
  const x = billing[kind]?.find((item) => item.id === id) || {};
  let fields = "",
    title = "";
  if (act === "tiers") {
    const { team, enterprise } = billing.tiers,
      { standard, custom } = enterprise.setup_fees;
    title = t("tiers.edit");
    // Field names are paths in the request body.
    fields =
      "<p>" + t("tiers.editHelp") + "</p><h3>" + t("team") + "</h3>" +
      number(t("tiers.platformFeeCents"), "team.platform_fee_monthly_cents", team.platform_fee_monthly_cents) +
      number(t("tiers.platformWorkers"), "team.platform_included_workers", team.platform_included_workers) +
      number(t("tiers.seatWorkers"), "team.included_workers_per_seat", team.included_workers_per_seat) +
      number(t("tiers.packSize"), "team.worker_pack_size", team.worker_pack_size) +
      number(t("tiers.packCents"), "team.worker_pack_monthly_cents", team.worker_pack_monthly_cents) +
      number(t("tiers.minSeats"), "team.min_seats", team.min_seats) +
      number(t("tiers.maxSeats"), "team.max_seats", team.max_seats) +
      "<h3>" + t("enterprise") + "</h3>" +
      number(t("tiers.annualSeatCents"), "enterprise.annual_seat_cents", enterprise.annual_seat_cents) +
      number(t("tiers.minSeats"), "enterprise.min_seats", enterprise.min_seats) +
      number(t("tiers.floorCents"), "enterprise.min_annual_cents", enterprise.min_annual_cents) +
      number(t("tiers.billedSeatWorkers"), "enterprise.included_workers_per_seat", enterprise.included_workers_per_seat) +
      number(t("tiers.packSize"), "enterprise.worker_pack_size", enterprise.worker_pack_size) +
      number(t("tiers.setupStandardCents"), "enterprise.setup_fees.standard.cents", standard.cents) +
      number(t("tiers.setupMinCents"), "enterprise.setup_fees.custom.min_cents", custom.min_cents) +
      number(t("tiers.setupMaxCents"), "enterprise.setup_fees.custom.max_cents", custom.max_cents);
  } else if (act === "policy") {
    title = t("policy");
    fields =
      number(t("trialDays"), "default_trial_days", p.default_trial_days) +
      number(t("annualDiscount"), "annual_discount_pct", p.annual_discount_pct) +
      number(
        t("grace"),
        "payment_offline_grace_days",
        p.payment_offline_grace_days,
      ) +
      toggle(t("proration"), "auto_proration", p.auto_proration) +
      "<p>" + t("warning") + "</p>" +
      number(t("seat"), "per_seat_cents", o.per_seat_cents) +
      number(t("worker"), "per_worker_cents", o.per_worker_cents) +
      toggle(t("cancel"), "cancel_at_period_end", r.cancel_at_period_end) +
      number(t("refund"), "new_annual_refund_days", r.new_annual_refund_days);
  } else if (act === "quote") {
    title = t("quote");
    fields =
      select(t("selection"), "bundle_id", ["", ...bundles]) +
      choices(t("individual"), "products", skus) +
      select(t("interval"), "interval", ["monthly", "annual"]) +
      input(t("promo"), "deal_code", "", "text", "") +
      "<details><summary>" + t("preview") + "</summary>" +
      number(t("currentPrice"), "current_cents", null, false) +
      number(t("period"), "period_days", 30) +
      number(t("left"), "remaining_days", 15) +
      '</details><pre id="estimate"></pre>';
  } else {
    title = t((id ? "edit." : "add.") + kind);
    if (kind !== "deals")
      fields = (id ? "" : input(t("id"), "id")) + input(t("name"), "name", x.name);
    if (kind === "products")
      fields +=
        input(t("description"), "description", x.description, "text", "") +
        number(t("price"), "monthly_cents", x.monthly_cents) +
        number(t("price.teamSeat"), "team_monthly_cents", x.team_monthly_cents, false) +
        number(
          t("inherit"),
          "annual_discount_pct",
          x.annual_discount_pct,
          false,
        );
    if (kind === "bundles")
      fields +=
        choices(t("included"), "products", [...skus, "core"], x.products) +
        number(t("bundleDiscount"), "bundle_discount_pct", x.bundle_discount_pct) +
        // Both prices are always sent, so an unchanged save keeps them and a blank one is computed again.
        number(t("price.fixedSolo"), "monthly_cents", x.fixed_monthly_cents, false) +
        number(t("price.fixedTeam"), "team_monthly_cents", x.team_monthly_cents, false) +
        "<p>" + t("price.fixedHelp") + "</p>";
    if (kind === "deals")
      fields =
        input(t("code"), "code", x.code) +
        select(
          t("type"),
          "type",
          ["percent_off", "fixed_amount_off", "free_months", "trial_extension", "lifetime_free_comp"],
          x.type,
        ) +
        number(t("value"), "value", x.value, false) +
        number(t("limit"), "max_redemptions", x.max_redemptions, false) +
        number(t("used"), "redemptions_count", x.redemptions_count ?? 0) +
        input(t("expiry"), "expires_at", localInput(x.expires_at), "datetime-local", 'step="any"') +
        toggle(t("active"), "active", x.active ?? true) +
        toggle(t("public"), "public", x.public ?? true) +
        "<p>" + t("lists") + "</p>" +
        choices(t("products"), "applicable_skus", skus, x.applicable_skus) +
        choices(t("bundles"), "applicable_bundles", bundles, x.applicable_bundles);
  }
  show(title, form(fields, act === "quote" ? t("calculate") : t("save")));
  submit(async (b) => {
    const f = modal.querySelector("form"),
      data = new FormData(f);
    for (const el of f.elements) {
      if (el.type === "number") b[el.name] = el.value === "" ? null : Number(el.value);
      if (el.type === "checkbox")
        b[el.name] = el.closest("fieldset") ? data.getAll(el.name) : el.checked;
    }
    if (act === "quote") {
      modal.querySelector("output").textContent = "";
      const result = $("#estimate");
      result.innerHTML = "";
      if (b.bundle_id) delete b.products;
      if (b.current_cents !== null)
        b.proration = {
          current_cents: b.current_cents,
          remaining_days: b.remaining_days,
          period_days: b.period_days,
        };
      const q = await admin("billing/quote", b);
      result.textContent = t("estimate", {
        subtotal: money(q.subtotal_cents), savings: money(q.discount_cents),
        total: money(q.total_cents), days: q.trial_days, amount: money(q.proration_cents),
      });
      return;
    }
    if (kind === "deals" && b.expires_at) b.expires_at = new Date(b.expires_at).toISOString();
    if (act === "tiers") {
      const body = {};
      for (const [name, value] of Object.entries(b)) {
        const path = name.split("."),
          key = path.pop();
        path.reduce((group, part) => (group[part] ??= {}), body)[key] = value;
      }
      await admin("billing/tiers", body, "PUT");
    } else if (act === "policy") {
      const { per_seat_cents, per_worker_cents, cancel_at_period_end, new_annual_refund_days, ...base } =
        b;
      await admin(
        "billing/policy",
        {
          ...base,
          overage_policy: { per_seat_cents, per_worker_cents },
          refund_cancellation_policy: { cancel_at_period_end, new_annual_refund_days },
        },
        "PUT",
      );
    } else await admin("billing/" + kind + (id ? "/" + id : ""), b, id ? "PATCH" : "POST");
    modal.close();
    await render();
  });
}

${trustScript}
document.onclick = async (e) => {
  const a = e.target.closest("[data-act]")?.dataset.act;
  if (!a) return;
  const [act, id, item] = a.split(":");
  try {
    if (act === "sso") return location.assign(security.sso_login_url);
    if (act === "trust") return await trustClick(id, item, e.target.closest("[data-act]"));
    if (act === "newInvite") {
      show(t("newInvite"), form(
        field(t("customInvite"), "code", "text", 'maxlength="128"') +
        field(t("inviteEmail"), "email", "email", "") +
        field(t("maxUses"), "max_uses", "number", 'required min="1" value="1"') +
        field(t("expiryDays"), "expires_in_days", "number", 'min="1" max="36500"') +
        field(t("notes"), "note", "text", ""), t("newInvite")));
      return submit(async b => {
        const created = await admin("invites", {
          code: b.code.trim() || undefined, max_uses: Number(b.max_uses),
          expires_in_days: Number(b.expires_in_days) || undefined, note: b.note,
          email: b.email.trim() || undefined,
        });
        modal.close();
        invitePage = 1;
        await render();
        toast(b.email.trim()
          ? (created.data.email_sent ? t("signupMailSent") : t("signupMailFailed"))
          : t("signupCreated"));
      });
    }
    if (act === "copySignup") {
      await navigator.clipboard.writeText(e.target.closest("tr").querySelector("code").textContent);
      return toast(t("copied"));
    }
    if (act === "invitePrev" || act === "inviteNext") {
      invitePage += act === "inviteNext" ? 1 : -1;
      if (invitePage < 1) invitePage = 1;
      return await render();
    }
    if (act === "revokeSignup" || act === "approveSignup" || act === "declineSignup") {
      if (act === "revokeSignup") await admin("invites/" + id + "/revoke", {});
      else if (act === "approveSignup") {
        const approved = await admin("waitlist/" + id + "/approve", {});
        await render();
        return toast(approved.data.email_sent ? t("signupMailSent") : t("signupMailFailed"));
      }
      else await admin("waitlist/" + id, { status: "declined" }, "PATCH");
      return await render();
    }
    if (["snapshot", "rollback", "resume"].includes(act)) {
      if (act === "rollback") {
        if (!confirm(t("confirmRollback"))) return;
        await api("recovery/rollback", { snapshot_id: id });
      } else if (act === "resume") {
        await api("migrations/run", {});
      } else await api("recovery/snapshots", {});
      await render();
      return toast(t({ snapshot: "snapshotCreated", rollback: "snapshotRestored", resume: "writesResumed" }[act]));
    }
    if (act === "close") {
      modal.close();
      modal.replaceChildren();
      return;
    }
    if (act === "tenant") {
      const tenant = tenants.find((x) => x.id === id) || {};
      const urls = ["core", "vibe", "bots", "pulse"];
      show(
        id ? t("editTenant") : t("addTenant"),
        form(
          input(t("name"), "name", tenant.name) +
            input(t("email"), "email", tenant.email, "email") +
            input(t("company"), "company", tenant.company, "text", "") +
            select(t("status"), "status", ["active", "comped", "trial", "suspended", "suspended_unpaid", "revoked"], tenant.status) +
            '<label>' + t("notes") + '<textarea name="notes">' +
            esc(tenant.notes) +
            "</textarea></label><details><summary>" + t("urls") + "</summary>" +
            urls
              .map((k) =>
                input("Blasto " + k[0].toUpperCase() + k.slice(1), k, tenant.instance_urls?.[k], "url", ""),
              )
              .join("") +
            "</details>",
          t("saveTenant"),
        ) + (id ? btn(t("deleteTenant"), "drop:" + id) : ""),
      );
      return submit(async (b) => {
        b.instance_urls = {};
        for (const k of urls) {
          if (b[k]) b.instance_urls[k] = b[k];
          delete b[k];
        }
        await admin("tenants" + (id ? "/" + id : ""), b, id ? "PATCH" : "POST");
        modal.close();
        await render();
      });
    }
    if (act === "drop") {
      if (!confirm(t("confirmTenant"))) return;
      await admin("tenants/" + id, undefined, "DELETE");
      modal.close();
      return await render();
    }
    if (act === "logout") {
      clearApps();
      const { logout_url } = await api("auth/logout", {});
      return logout_url ? location.assign(logout_url) : location.reload();
    }
    if (["edit", "policy", "quote", "tiers"].includes(act)) return billingDialog(act, id, item);
    if (act === "remove") {
      if (!confirm(t("confirmItem"))) return;
      await admin("billing/" + id + "/" + item, undefined, "DELETE");
      return await render();
    }
    if (act === "tab") current = Number(id);
    else if (["trial", "free_comp", "invite"].includes(act)) return issue(act);
    else if (act === "totp") {
      const enable = !security.totp_enabled;
      const setup = enable ? await api("auth/totp/setup", {}) : null;
      show(
        enable ? t("configure") : t("disable"),
        form(
          (setup
            ? "<p>" + t("secret") + "</p><pre>" + esc(setup.secret) + "</pre>"
            : "") + otp(),
          enable ? t("enable") : t("disable"),
        ),
      );
      return submit(async (b) => {
        await api("auth/totp/" + (enable ? "enable" : "disable"), b);
        modal.close();
        await start();
      });
    } else if (act === "copy" || act === "key") {
      await navigator.clipboard.writeText(
        act === "key"
          ? licenses.find((l) => l.id === id).license_key
          : codes.find((c) => c.id === id).code,
      );
      return toast(t("copied"));
    } else if (act === "delete") {
      if (!confirm(t("confirmCode"))) return;
      await admin("codes/" + id, undefined, "DELETE");
    } else if (act === "14" || act === "30") {
      const r = await admin("licenses/" + id + "/extend", {
        days: Number(act),
        send_email: $("#send-extension").checked,
      });
      toast(r.delivery ? t("extendedMail", { status: t(r.delivery) }) : t("extended"));
    } else {
      if (act === "revoked" && !confirm(t("confirmLicense"))) return;
      await admin("licenses/" + id + "/status", { status: act });
    }
    await render();
  } catch (error) {
    toast(errorText(error));
  }
};
const device = [...(navigator.languages || []), navigator.language || ""]
  .map(tag => tag.toLowerCase().split("-")[0]).find(k => Object.hasOwn(locales, k));
setLanguage(${negotiated} ? "${language}" : device || "${language}");
start().catch((error) => {
  if ($("#login-error")) showAuthError(errorText(error));
  else toast(errorText(error));
});
</script></body></html>`;
}
