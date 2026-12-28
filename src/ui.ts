import { appSwitcherScript, appSwitcherStyles } from "./app-switcher-ui.ts";
import { asset, assetAddress } from "./assets.ts";
import { catalogs, translate } from "./i18n.ts";
import { pageStart, styleLink, uiScriptTag } from "./page-shell.ts";
import { dashboardStyles } from "./ui-styles.ts";
import { timestampOptions } from "./datetime.ts";
import { INTL_LOCALES } from "./locale-format.ts";
import type { Language } from "./languages.ts";
import type { SwitcherApp } from "./app-switcher.ts";
import { menuIconPath } from "./topbar.ts";

const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
asset("dashboard.css", dashboardStyles + "\n" + appSwitcherStyles);
// One file for each language. The page loads its own at start and the other one when somebody picks it.
const copyFile = (language: string) => `copy-${language}.js`;
for (const [language, messages] of Object.entries(catalogs))
  asset(copyFile(language), `(globalThis.blastoCopy ??= {}).${language} = ${json(messages)};\n`);

/** The static part of the page is cached. Only values that depend on the request or the configuration are inline. */
export function renderHtml(language: Language, negotiated: boolean, siteKey = "", apps: SwitcherApp[] = []) {
  const files = Object.fromEntries(Object.keys(catalogs).map((lang) => [lang, assetAddress(copyFile(lang))]));
  return `${pageStart(language, "Blasto Admin")}
${styleLink("dashboard.css")}${siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script>' : ""}</head><body>
<div id="root"><main class="page-loading"><p role="status">${translate(language, "pageLoading")}</p>${'<div class="loading-block" aria-hidden="true"></div>'.repeat(3)}</main></div><div class="blasto-nav-backdrop" hidden></div><dialog id="modal" aria-labelledby="modal-title"></dialog><dialog id="jump"></dialog>
<div id="blasto-toasts" class="toast-region" aria-live="polite" aria-relevant="additions"></div>
<script>
const pageLanguage = ${json(language)}, languageKnown = ${negotiated}, copyFiles = ${json(files)};
const turnstileSiteKey = ${json(siteKey)};
const bootApps = ${json(apps)};
</script>
${uiScriptTag()}
<script src="${files[language]}"></script>
<script src="${assetAddress("dashboard.js")}"></script></body></html>`;
}

/** The dashboard. It is the same for everybody, so it must never contain a value of a request. */
asset("dashboard.js", String.raw`const $ = (s) => document.querySelector(s),
  root = $("#root"),
  modal = $("#modal");
const catalogs = globalThis.blastoCopy ??= {};
const locales = ${JSON.stringify(INTL_LOCALES)};
let lang, locale, timestamp;
function t(key, values = {}) {
  const messages = catalogs[lang];
  if (!Object.hasOwn(messages, key)) return key;
  return messages[key].replace(/{{(\w+)}}/g, (_, name) => values[name]);
}
const catalogLabel = (value) => Object.hasOwn(catalogs[lang], "default." + value)
  ? t("default." + value) : value;
/** Adds the copy of a language that this page has not loaded yet. */
const loadCopy = (language) => catalogs[language] || new Promise((resolve, reject) => {
  const script = document.createElement("script");
  script.src = copyFiles[language];
  script.onload = resolve;
  script.onerror = () => {
    script.remove();
    reject(new Error());
  };
  document.head.append(script);
});
function setLanguage(language) {
  lang = language;
  document.documentElement.lang = lang;
  document.documentElement.dir = "ltr";
  locale = locales[lang];
  timestamp = new Intl.DateTimeFormat(locale, ${JSON.stringify(timestampOptions)});
  BlastoUI.setStrings(Object.fromEntries(Object.keys(catalogs[lang])
    .filter((key) => key.startsWith("ui.")).map((key) => [key.slice(3), t(key)])));
  updateLabels();
}
function switcher() {
  return '<select id="language" class="language" aria-label="' + t("language") + '">' +
    Object.keys(locales).map(k => '<option lang="' + k + '" value="' + k + '"' +
      (lang === k ? " selected" : "") + '>' + t(k) + '</option>').join("") + '</select>';
}
let languageChoice = 0;
document.onchange = async (event) => {
  if (event.target.id !== "language") return;
  const choice = ++languageChoice, { value } = event.target;
  try {
    await loadCopy(value);
  } catch (error) {
    if (choice !== languageChoice) return;
    event.target.value = lang;
    return toastError(error);
  }
  // A newer choice wins, whichever file arrives first.
  if (choice !== languageChoice) return;
  setLanguage(value);
  document.cookie = "blasto_locale=" + lang + "; Path=/; Max-Age=31536000; SameSite=Lax";
  clearToasts();
  if (security?.authenticated) return refresh();
  return display().catch((error) => showAuthError(errorText(error)));
};
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
${appSwitcherScript}
function updateLabels() {
  names = {
    free: t("free"),
    free_comp: t("free_comp"),
    trial: t("trial"),
    solo: t("solo"),
    pro: t("pro"),
    team: t("team"),
    enterprise: t("enterprise"),
  };
  tabs = [t("tenants"), t("codes"), t("billing"), t("audit"), t("settings"), t("updatesRecovery"), t("access"), t("trust.title"), t("inv.title")];
  labels = { products: t("productsTitle"), bundles: t("bundles"), deals: t("deals") };
}
let names, tabs, labels;
let current = 0,
  security,
  licenses = [],
  tenants = [],
  codes = [],
  query = "",
  invitePage = 1,
  pageGeneration = 0;
const toast = (message, kind = "success", action) => BlastoUI.toast(message, { kind, action });
const clearToasts = () => $("#blasto-toasts")?.replaceChildren?.();
// Failures of a page load or refresh. Failures of an action show next to its button instead.
const toastError = (error, retry) =>
  toast(errorText(error), "error", retry && { label: t("ui.retry"), onClick: retry });

/**
 * Runs a request under the shared button states. The task only does the work, so Retry repeats
 * nothing else. Message and done follow a success, and done must not throw.
 */
async function perform(button, task, { pending, success, message, done, errorBox, onError, resetMs } = {}) {
  let after;
  const options = {
    pendingLabel: pending && t(pending), successLabel: success && t(success), errorBox, onError, resetMs,
    onSuccess(value) { after = done?.(value); },
  };
  const result = await BlastoUI.runAction(button, async () => {
    try {
      const value = await task();
      options.toast = typeof message === "function" ? message(value) : message && t(message);
      return value;
    } catch (error) {
      throw Object.assign(new Error(errorText(error)), { status: error?.status });
    }
  }, options);
  await after;
  return result;
}
/** Draws the current page again and shows that it is loading. */
async function refresh() {
  root.ariaBusy = "true";
  try {
    await render();
  } catch (error) {
    toastError(error, refresh);
  } finally {
    root.ariaBusy = "false";
  }
}
globalThis.addEventListener?.("unhandledrejection", (event) => toastError(event.reason));

let themeChosen = false;
/** Saves a choice from Appearance to the Core profile. This browser has already applied and kept it. */
async function saveTheme(theme_preference) {
  themeChosen = true;
  if (!security?.authenticated) return;
  let synced = !security.sso_enabled;
  try {
    synced ||= (await api("profile/theme", { theme_preference }, "PUT")).synced;
  } catch {}
  if (BlastoUI.getPreference() !== theme_preference) return;
  clearToasts();
  if (synced) toast(t("themeSaved"));
  else toast(t("themeLocal"), "info");
}
/** The Core profile wins over this browser unless the operator has just picked a theme. */
async function loadTheme() {
  if (!security.authenticated || !security.sso_enabled) return;
  let saved = security.user?.theme_preference;
  try {
    saved ??= (await api("profile/theme")).theme_preference;
  } catch {}
  if (saved && !themeChosen) BlastoUI.initTheme({ profilePreference: saved });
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
    throw Object.assign(new ApiError(data.message || t("requestFailed")), { status: r.status });
  }
  if ((body || method === "DELETE") &&
      (/^admin\/(tenants|licenses|invoices)(\/|$)/.test(path) || path === "recovery/rollback")) clearApps();
  return data;
}
const admin = (p, b, m) => api("admin/" + p, b, m);
/** Kind is true for the primary action, or the name of another button variant. */
const btn = (label, act, kind, disabled = false) =>
  '<button type="button" data-act="' + act + '" class="btn btn-' +
  (kind === true ? "primary" : kind || "secondary") + '"' + (disabled ? " disabled" : "") + ">" + label + "</button>";
const group = (...buttons) => {
  const content = buttons.filter(Boolean).join("");
  return content && '<div class="action-group">' + content + "</div>";
};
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
  "<form>" + body + '<div class="form-actions"><button class="btn btn-primary primary">' + label +
  '</button><span class="form-status" role="status"></span></div><output></output></form>';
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
  if (!banner) return toast(message, "error");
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
  form.insertBefore(host, form.querySelector(".form-actions"));
  const render = () => {
    turnstileId = window.turnstile.render(host, { sitekey: turnstileSiteKey, action });
  };
  if (window.turnstile) render();
  else document.querySelector('script[src*="turnstile"]').addEventListener("load", render, { once: true });
}
/**
 * Connects the open form. Dialog forms that save track unsaved changes and close after a success.
 * Keep leaves the dialog open. Failed sign-ins use the banner of the card.
 */
function submit(task, { keep = false, ...options } = {}) {
  const dialog = modal.open;
  const f = dialog ? modal.querySelector("form") : $("form");
  const status = (state) => { if (dialog && !keep) BlastoUI.setFormDirty(f, state); };
  f.oninput = () => status("dirty");
  f.onsubmit = (e) => {
    e.preventDefault();
    if (!dialog) clearAuthError();
    return perform(f.querySelector(".primary"), async () => {
      status("saving");
      const value = await task(Object.fromEntries(new FormData(f)));
      status("clean");
      if (dialog && !keep && f.isConnected) closeModal();
      return value;
    }, {
      pending: "ui.saving", ...options, errorBox: f.querySelector("output"),
      onError(error) {
        status("error");
        if (!dialog) showAuthError(error.message);
        resetTurnstile();
      },
    });
  };
}
function show(title, body) {
  modal.innerHTML =
    '<div class="sheet-head"><h2 id="modal-title">' + title + "</h2>" + btn(t("close"), "close", "ghost") + "</div>" + body;
  modal.showModal();
}
function closeModal() {
  modal.close();
  modal.replaceChildren();
}
const holdsEdits = (f) => f?.dataset?.formState && !["clean", "saving"].includes(f.dataset.formState);
async function leaveModal() {
  const f = modal.querySelector("form");
  if (holdsEdits(f)) {
    if (!await BlastoUI.confirmDialog(t("discardChanges"), { danger: true, confirmLabel: t("discard") })) return;
    BlastoUI.setFormDirty(f, "clean");
  }
  closeModal();
}
modal.oncancel = (event) => {
  event.preventDefault();
  leaveModal();
};
// Browsers may close a dialog on a repeated Escape or back gesture without asking the page.
// The first handler asks anyway. The second one brings back a form that still holds edits.
modal.onkeydown = (event) => {
  if (event.key !== "Escape") return;
  event.preventDefault();
  leaveModal();
};
modal.onclose = () => {
  if (modal.open || !holdsEdits(modal.querySelector("form"))) return;
  modal.showModal();
  // A question left open would now sit behind the form. Closing it answers no.
  for (const question of document.querySelectorAll?.("dialog.blasto-dialog") ?? []) question.close();
};
// The lists that came with the confirmed session. The first dashboard uses them once, later ones ask again.
let opening;
async function start() {
  try {
    ({ dashboard: opening, ...security } = await api("auth/session?view=dashboard"));
    loadTheme();
    if (security.authenticated) return await refresh();
    if (security.sso_auto && security.sso_login_url) {
      location.assign(security.sso_login_url + "?auto=1");
      return;
    }
    await display();
  } catch (error) {
    security ??= { authenticated: false, setup_required: false, totp_enabled: false, sso_enabled: false };
    try {
      await display();
    } catch {}
    showAuthError(errorText(error));
  }
}
async function display() {
  if (security.authenticated) return await refresh();
  if (!security.authenticated && security.sso_enabled) {
    root.innerHTML = guestBar() +
      '<main class="blasto-signin"><section class="blasto-signin-card">' +
      "<h1>" + t("login") + "</h1><p>" + t("ssoHelp") + "</p>" +
      authErrorBanner() +
      btn(t("ssoLogin"), "sso", true) +
      "</section></main>";
    mountBar();
    drawApps();
  } else if (!security.authenticated) {
    const setup = security.setup_required;
    root.innerHTML = guestBar() +
      '<main class="blasto-signin"><section class="blasto-signin-card">' +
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
      "</section></main>";
    mountTurnstile($("form"), setup ? "setup" : "login");
    mountBar();
    drawApps();
    submit((b) => {
      b.totp = b.code;
      return api("auth/" + (setup ? "setup" : "login"), b);
    }, { pending: setup ? "ui.working" : "signingIn", done: start });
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
const pillKinds = {
  success: "active approved sent healthy current applied completed monitoring read allow lastValid",
  info: "trial comped running",
  queued: "pending outbox",
  warning: "suspended suspended_unpaid paused held degraded write_reversible approval_required exhausted alert",
  danger: "revoked expired declined denied deny failed safe_mode crash_loop high_risk frozen open",
};
const pill = (text, value) => {
  const kind = Object.keys(pillKinds).find((k) => pillKinds[k].split(" ").includes(value)) || "neutral";
  return '<span class="pill pill-' + kind + '">' + text + "</span>";
};
const badge = (x) => pill(esc(t(x)), x);
const strip = (state, summary) => '<div class="status-strip" role="status">' + badge(state) +
  '<span class="status-strip-summary">' + summary + "</span></div>";
// Phones show each row as a card. The roles keep it a table for screen readers.
function table(headers, rows, empty) {
  return rows.length
    ? '<div class="table-wrap"><table role="table"><thead role="rowgroup"><tr role="row">' +
        headers.map((x) => '<th role="columnheader">' + x + "</th>").join("") +
        '</tr></thead><tbody role="rowgroup">' +
        rows.map((r) => '<tr role="row">' + r.map((x, i) =>
          '<td role="cell" data-label="' + headers[i].replaceAll('"', "&quot;") + '"><div class="cell">' + x + "</div></td>").join("") +
          "</tr>").join("") +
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
        const action = (label, a, kind) => btn(label, a + ":" + l.id, kind);
        return [
          '<button class="link" data-act="tenant:' +
            tenant.id +
            '">' +
            esc(tenant.name) +
            "</button><small>" +
            esc(tenant.email) +
            "</small>" + (tenant.cloud ? "<small>" + esc(tenant.cloud.host) + " · " +
              esc(t("cloud.stage." + tenant.cloud.stage)) + "</small>" : ""),
          l ? names[l.plan] : "-",
          badge(l?.status || tenant.status),
          l ? date(l.expires_at) : "-",
          l
            ? group(
                l.plan === "trial" && ["active", "expired"].includes(l.status) &&
                  action(t("days", { n: 14 }), "14") + action(t("days", { n: 30 }), "30"),
                l.status === "active" || l.status === "expired"
                  ? action(t("suspend"), "suspended")
                  : action(t("restore"), "active"),
                action(t("copyKey"), "key"),
                l.status !== "revoked" && action(t("revoke"), "revoked", "danger"),
              )
            : "-",
        ];
      }),
    query
      ? t("noMatches")
      : t("noLicenses"),
  );
}
async function render(requestedPage = invitePage) {
  const tab = current, language = lang;
  const generation = ++pageGeneration;
  const ready = opening;
  opening = undefined;
  let content = "",
    buttons = "";
  if (tab === 0) {
    const [k, tenantData, l] = ready ? [ready.overview, ready, ready] : await Promise.all([admin("overview"), admin("tenants"), admin("licenses")]);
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
            '<span class="icon-badge"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
            path +
            '"/></svg></span></div><strong>' +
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
        group(btn(t("copy"), "copy:" + c.id), btn(t("delete"), "delete:" + c.id, "danger")),
      ]),
      t("noCodes"),
    );
  } else if (tab === 6) {
    buttons = btn(t("newInvite"), "newInvite", true);
    const [{ requests }, { invites, pagination }] = await Promise.all([
      admin("waitlist").then((r) => r.data),
      admin("invites?page=" + requestedPage + "&page_size=25").then((r) => r.data),
    ]);
    if (generation !== pageGeneration) return;
    const pages = Math.max(pagination.total_pages, 1);
    if (requestedPage > pages) return render(pages);
    invitePage = pagination.page;
    content =
      '<h2 class="pad">' + t("waitlist") + "</h2>" +
      (requests.some((r) => r.status === "pending")
        ? '<div class="row pad">' + btn(t("approveSelected"), "approveSelected") + "</div>" : "") +
      table(
        [t("name"), t("email"), t("company"), t("useCase"), t("status"), t("actions")],
        requests.map(r => [
          (r.status === "pending" ? '<label><input type="checkbox" data-request="' + esc(r.id) + '"> ' + esc(r.name) + "</label>" : esc(r.name)),
          esc(r.email), esc(r.company), esc(r.use_case), badge(r.status),
          (r.status !== "pending" && r.invite_code ? "<code>" + esc(r.invite_code) + "</code>" : "") + group(
            r.status === "pending" && btn(t("approveInvite"), "approveSignup:" + r.id, true),
            r.status === "pending" && btn(t("decline"), "declineSignup:" + r.id, "danger"),
            r.status !== "pending" && r.invite_code && btn(t("copy"), "copySignup"),
            btn(t("delete"), "deleteSignup:" + r.id, "danger"),
          ),
        ]), t("noRequests"),
      ) +
      '<h2 class="pad section-line">' + t("signupInvites") + "</h2>" +
      table(
        [t("code"), t("uses"), t("expires"), t("status"), t("actions")],
        invites.map(c => {
          const status = c.revoked_at ? "revoked"
            : Date.parse(c.expires_at) <= Date.now() ? "expired"
            : c.uses_count >= c.max_uses ? "exhausted" : "active";
          return [
            "<code>" + esc(c.code) + "</code><small>" + esc(c.email || "") +
              (c.email && c.note ? " · " : "") + esc(c.note) + "</small>",
            c.uses_count + " / " + c.max_uses, date(c.expires_at), badge(status),
            group(btn(t("copy"), "copySignup"),
              !c.revoked_at && btn(t("revoke"), "revokeSignup:" + c.id, "danger")),
          ];
        }), t("noInvites"),
      ) + '<div class="row spread pad"><span class="muted">' +
      t("invitePage", { page: pagination.page, pages }) + " · " +
      t("inviteTotal", { total: pagination.total }) +
      "</span>" + group(
        btn(t("previous"), "invitePrev", "secondary", !pagination.has_prev),
        btn(t("next"), "inviteNext", "secondary", !pagination.has_next),
      ) + "</div>";
  } else if (tab === 8) {
    const [data, owners, grants] = await Promise.all([admin("invoices"), admin("tenants"), admin("licenses")]);
    tenants = owners.tenants;
    licenses = grants.licenses;
    invoiceOptions = data.options;
    buttons = btn(t("inv.new"), "newInvoice", true, !tenants.length);
    content = invoicePage(data.invoices);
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
    const lastGood = status.last_known_good_snapshot;
    buttons = group(
      lastGood && btn(t("rollback"), "rollback:" + lastGood, "danger"),
      status.safe_mode
        ? btn(t("validateResume"), "resume", true)
        : btn(t("createSnapshot"), "snapshot", true),
    );
    function snapshotLabel(label) {
      const match = /^Before schema v(\d+)$/.exec(label);
      return match ? t("beforeSchema", { version: match[1] }) : catalogLabel(label);
    }
    const healthy = !status.show_history;
    const health = status.safe_mode ? "safe_mode" : healthy ? "healthy" : "degraded";
    content =
      '<div class="pad">' + strip(health, t(health)) +
      (status.safe_mode ? "<p>" + t("writesPaused", { reason: esc(t(status.recovery_status)) }) + "</p>" : "") +
      "</div>";
    if (!healthy) {
      content +=
        '<h2 class="pad">' + t("componentUpdates") + '</h2>' +
        table([t("component"), t("health"), t("rollout"), t("recentCrashes")],
          updates.components.map(c => [esc(c.component), badge(c.health), esc(t(c.rollout_status)), c.crashes]), t("noReports")) +
        '<h2 class="pad">' + t("snapshots") + '</h2>' +
        table([t("snapshot"), t("created"), t("schema"), t("restore")],
          history.snapshots.map(s => [esc(snapshotLabel(s.label)) + (s.is_last_known_good ? " · " + t("lastGood") : ""),
            date(s.created_at), s.schema_version, group(btn(t("rollback"), "rollback:" + esc(s.id), "danger"))]), t("noSnapshots")) +
        '<h2 class="pad">' + t("migrationHistory") + '</h2>' +
        table([t("version"), t("migration"), t("applied"), t("status")],
          status.migrations.map(m => [m.version, esc(t(m.name)), date(m.applied_at), badge(m.status)]), t("noMigrations"));
    }
  } else if (tab === 7) {
    const core = bootApps.find((app) => app.id === "core");
    content = '<div class="pad"><p>' + t("trust.help") + "</p>" +
      (core?.web_url
        ? '<p><a class="btn btn-primary" href="' + esc(core.web_url) + '">' + t("trust.open") + "</a></p>"
        : "<p>" + t("trust.missing") + "</p>") +
      "</div>";
  } else {
    const outbox =
      (await admin("outbox")).outbox
        .map(
          (m) =>
            '<details class="pad section-line"><summary>' +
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
      '<div class="pad"><h2>' + t("appearance") + '</h2><p id="theme-help">' + t("themeHelp") + '</p>' + themeControl("theme-help") +
      '</div><div class="pad section-line">' +
      (security.sso_enabled
        ? '<h2>' + t("ssoAccount", { user: esc(security.user?.username || security.user?.email || "-") }) +
          '</h2><p>' + t("ssoAccountHelp") + '</p>'
        : '<h2>' + t("twoFactor") + '</h2>' + strip(security.totp_enabled ? "active" : "inactive", t("factorHelp")) + '<br>' +
          group(btn(security.totp_enabled ? t("disable") : t("configure"), "totp", security.totp_enabled ? "danger" : true))) +
      '</div><details class="pad section-line" id="outbox-history"><summary>' + t("outboxTitle") + '</summary>' +
      outbox + '</details>';
  }
  if (tab !== current || language !== lang || generation !== pageGeneration) return;
  const title = tab ? tabs[tab] : t("dashboard");
  // An open sheet is replaced below. Closing it first releases the page and returns the focus.
  BlastoUI.closeNavSheet();
  const active = document.activeElement?.closest?.("#root [data-act], #root [id]");
  root.innerHTML = header(tab, title) +
    '<main><div class="page-head row spread"><div><small class="eyebrow">' + t("workspace") +
    '</small><h1 id="page-title" tabindex="-1">' + title + '</h1></div>' + (buttons && group(buttons)) + "</div>" +
    (tab ? '<section class="panel">' + content + "</section>" : content) +
    "</main>";
  mountApps();
  mountBar();
  BlastoUI.syncThemeControls();
  root.querySelector?.('.page-nav [aria-current="page"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  if (active) {
    // The same control in the new page, or the title when the action removed it.
    const { act } = active.dataset;
    (root.querySelector(act ? '[data-act="' + act + '"]' : "#" + active.id) || $("#page-title")).focus({ preventScroll: true });
  }
  if (tab === 2) mountCalculator();
  if (!tab) {
    rows();
    $("input[type=search]").oninput = (e) => {
      query = e.target.value;
      rows();
    };
  }
}
const themeControl = (help) =>
  '<p class="eyebrow">' + t("ui.theme") + '</p><div data-blasto-theme-control aria-label="' + t("ui.theme") +
  '"' + (help ? ' aria-describedby="' + help + '"' : "") + "></div>";
const sheet = (id, title, body) =>
  '<div class="blasto-nav-sheet" id="' + id + '" aria-label="' + title + '" hidden><div class="sheet-head"><h2>' + title +
  '</h2><button type="button" class="icon-btn" data-blasto-nav-close aria-label="' + t("close") + '">✕</button></div>' + body + "</div>";
const barButton = (id, target, label, path, className = "") =>
  '<button type="button" class="icon-btn' + className + '" id="' + id + '" aria-controls="' + target + '" aria-expanded="false" aria-label="' + label +
  '"><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="' +
  path + '"/></svg></button>';
/** The shared top bar in its fixed order. The menu button replaces the switcher on phones. */
function topbar(title, account, actions = "") {
  return '<header class="blasto-topbar">' +
    barButton("menu", "nav-sheet", t("menu"), "${menuIconPath}", " blasto-topbar-menu") +
    '<div class="blasto-app-switcher"><button type="button" class="blasto-app-switcher-btn" data-blasto-app-switcher></button></div>' +
    '<a class="blasto-topbar-brand" href="/"><img src="/app-icons/admin.svg" alt=""><span class="blasto-topbar-name">Blasto Admin</span></a>' +
    (title && '<span class="blasto-topbar-title">' + title + "</span>") +
    '<span class="blasto-topbar-spacer"></span>' +
    (actions && '<div class="blasto-topbar-actions">' + actions + "</div>") +
    (account && '<div class="blasto-topbar-account">' + account + "</div>") + "</header>";
}
const appList = '<div data-blasto-app-list></div>';
/** Before sign-in the bar names the app and holds the language, so the card repeats neither. */
const guestBar = () => topbar("", "", switcher()) + sheet("nav-sheet", t("menu"), appList);
/** Connects a new top bar and its sheets. */
function mountBar() {
  for (const id of ["#nav-sheet", "#account-sheet"]) BlastoUI.initNavSheet($(id));
}
function header(tab, title) {
  const pages = (className) => tabs.map((label, i) =>
    '<button type="button" class="' + className + '" data-act="tab:' + i + '"' + (i === tab ? ' aria-current="page"' : "") + ">" +
    label + "</button>").join("");
  const user = security.user?.username || security.user?.email;
  return topbar(title,
      barButton("account", "account-sheet", t("account"), "M12 4a4 4 0 1 0 .01 0M4 21a8 8 0 0 1 16 0") +
      '<button type="button" class="btn btn-ghost" data-act="logout">' + t("logout") + "</button>") +
    '<nav class="page-nav" aria-label="' + t("pages") + '">' + pages("") + "</nav>" +
    sheet("nav-sheet", t("menu"), appList +
      '<nav class="sheet-section" aria-label="' + t("pages") + '"><p class="eyebrow">' + t("pages") + "</p>" + pages("nav-item") + "</nav>") +
    sheet("account-sheet", t("account"),
      (user ? '<div class="sheet-section"><p>' + t("ssoAccount", { user: esc(user) }) + "</p></div>" : "") +
      '<div class="sheet-section">' + themeControl() + "</div>" +
      '<div class="sheet-section"><label for="language">' + t("language") + "</label>" + switcher() + "</div>" +
      '<div class="sheet-section">' + btn(t("logout"), "logout") + "</div>");
}
function issue(mode) {
  const invite = mode === "invite",
    trial = mode === "trial";
  const title = invite ? t("generate") : trial ? t("startTrial") : t("grant");
  const fields =
    '<label>' + t("plan") + '<select name="plan">' +
    Object.entries(names)
      .filter(([k]) => k !== "free")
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
  submit((b) => {
    for (const k of Object.keys(b)) if (!b[k]) delete b[k];
    for (const k of ["duration_days", "max_redemptions"]) if (b[k]) b[k] = Number(b[k]);
    if (b.expires_at) b.expires_at = new Date(b.expires_at).toISOString();
    if (b.entitlements) b.entitlements = JSON.parse(b.entitlements);
    b.send_email = !!b.send_email;
    return admin(invite ? "codes" : "licenses", b);
  }, {
    pending: "ui.working",
    message: (r) => (invite ? t("generated") : t("issued")) +
      (r.delivery ? " · " + t("delivery", { status: t(r.delivery) }) : ""),
    done() {
      current = invite ? 1 : 0;
      query = "";
      return refresh();
    },
  });
}
let invoiceOptions;
function invoicePage(rows) {
  const owners = new Map(tenants.map(x => [x.id, x.email]));
  return table(
    ["inv.number", "tenant", "inv.payment", "inv.amount", "inv.due", "status", "actions"].map(k => t(k)),
    rows.map(x => [
      "<strong>" + esc(x.invoice_number) + "</strong><br>" + esc(x.po_number || "–"),
      esc(owners.get(x.tenant_id) || x.tenant_id),
      t("inv." + x.payment_method) + "<br>" + t("inv." + x.net_terms),
      money(x.amount_cents), date(x.due_at),
      pill(t("inv." + x.status), x.status),
      group(...x.actions.map(op => btn(t("inv.action." + op), "invoice:" + x.id + ":" + op))) || "–",
    ]), t("inv.empty"),
  );
}
function newInvoice() {
  const choose = (key, name, values) => picker(t(key), name, values.map(v => [v, t("inv." + v)]));
  show(t("inv.new"), form(
    picker(t("tenant"), "tenant_id", tenants.map(x => [x.id, esc(x.email)])) +
    '<div id="invoice-license"></div>' +
    choose("inv.payment", "payment_method", invoiceOptions.methods) +
    choose("inv.terms", "net_terms", invoiceOptions.terms) +
    choose("inv.activation", "activation_mode", invoiceOptions.modes) +
    input(t("inv.poNumber"), "po_number", "", "text", "") +
    input(t("inv.cents"), "amount_cents", "", "number", 'required min="0" step="0.01"') +
    input(t("notes"), "notes", "", "text", ""), t("inv.create")));
  const tenant = modal.querySelector('[name="tenant_id"]');
  const update = () => {
    $("#invoice-license").innerHTML = picker(t("inv.license"), "license_id",
      [["", "–"], ...licenses.filter(l => l.tenant_id === tenant.value)
        .map(l => [l.id, esc(t(l.plan)) + " · " + esc(l.id)])]);
  };
  tenant.onchange = update;
  update();
  return submit(b => admin("invoices", { ...b, amount_cents: toCents(b.amount_cents) }),
    { done: refresh, message: "ui.savedNow" });
}

let billing;
const money = (n) =>
  n === null
    ? "-"
    : new Intl.NumberFormat(locale, { style: "currency", currency: "USD" }).format(n / 100);
const percent = (n) => new Intl.NumberFormat(locale, { style: "percent" }).format(n / 100);
const fromCents = (cents) => (cents == null || cents === "" ? "" : (Number(cents) / 100).toFixed(2));
const toCents = (value) => (value === "" || value == null ? null : Math.round(Number(value) * 100));
const moneyField = (name) => name === "cents" || name.endsWith("_cents") || name.endsWith(".cents");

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
  hosting: "self", packs: 0, setup_tier: "none", setup_amount: "", deal_code: "", override: false,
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
  let fields = picker(t("cloud.hosting"), "hosting", [
    ["self", t("cloud.self")], ["cloud", "Blasto Cloud"],
  ], calc.hosting);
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
    (String(calc.deal_code).trim() ? toggle(t("calc.override"), "override", calc.override) : "")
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
function paintCalcFields() {
  const active = document.activeElement,
    name = active && active.name,
    start = active && active.selectionStart,
    end = active && active.selectionEnd;
  $("#calc-fields").innerHTML = calcFields();
  const next = name && $("#calculator")?.querySelector?.('[name="' + name + '"]');
  if (!next?.focus) return;
  next.focus();
  if (start != null) next.setSelectionRange?.(start, end);
}
function readCalculator(form) {
  const data = new FormData(form),
    tier = data.get("tier");
  if (tier !== calc.tier) {
    calc.tier = tier;
    paintCalcFields();
    return;
  }
  if (data.has("hosting")) calc.hosting = data.get("hosting");
  if (data.has("seats")) calc.seats[tier] = data.get("seats");
  const hadDeal = !!String(calc.deal_code).trim();
  for (const k of ["packs", "setup_tier", "setup_amount", "deal_code"]) if (data.has(k)) calc[k] = data.get(k);
  const hasDeal = !!String(calc.deal_code).trim();
  if (hadDeal !== hasDeal) {
    if (!hasDeal) calc.override = false;
    paintCalcFields();
  } else calc.override = data.has("override");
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
  if (calc.hosting === "cloud") body.hosting = "cloud";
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
      (annual ? q.total_cents : recurring * 12 -
        (once ? (recurring - (q.hosting?.total_cents ?? 0)) * Math.min(12, deal.value) : 0)));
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
  } else items.push([t("calc.flat"), per(q.subtotal_cents - (q.hosting?.total_cents ?? 0))]);
  if (q.hosting) items.push(
    [t("cloud.base"), per(q.hosting.base_cents)],
    [t("cloud.people", { n: q.hosting.users }), per(q.hosting.user_cents * q.hosting.users)],
  );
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
    '<div class="pad row spread"><div><h2>' + t("pricing") + '</h2><p>' + t("pricingHelp", { pct: p.annual_discount_pct }) + '</p></div>' +
    group(btn(t("policy"), "policy"), btn(t("quote"), "quote", true)) +
    "</div>" +
    tierSummary() +
    Object.keys(labels)
      .map((kind) => {
        const deal = kind === "deals",
          team = billing.tiers.team[kind];
        return (
          (deal ? calculator() : "") +
          '<div class="pad section-line row spread"><h2>' +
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
                group(btn(t("edit"), "edit:" + kind + ":" + x.id), btn(t("delete"), "remove:" + kind + ":" + x.id, "danger"));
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
const dollars = (label, k, cents, required = true) =>
  input(label, k, fromCents(cents), "number", 'min="0" step="0.01" ' + (required ? "required" : ""));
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
      dollars(t("tiers.platformFeeCents"), "team.platform_fee_monthly_cents", team.platform_fee_monthly_cents) +
      number(t("tiers.platformWorkers"), "team.platform_included_workers", team.platform_included_workers) +
      number(t("tiers.seatWorkers"), "team.included_workers_per_seat", team.included_workers_per_seat) +
      number(t("tiers.packSize"), "team.worker_pack_size", team.worker_pack_size) +
      dollars(t("tiers.packCents"), "team.worker_pack_monthly_cents", team.worker_pack_monthly_cents) +
      number(t("tiers.minSeats"), "team.min_seats", team.min_seats) +
      number(t("tiers.maxSeats"), "team.max_seats", team.max_seats) +
      "<h3>" + t("enterprise") + "</h3>" +
      dollars(t("tiers.annualSeatCents"), "enterprise.annual_seat_cents", enterprise.annual_seat_cents) +
      number(t("tiers.minSeats"), "enterprise.min_seats", enterprise.min_seats) +
      dollars(t("tiers.floorCents"), "enterprise.min_annual_cents", enterprise.min_annual_cents) +
      number(t("tiers.billedSeatWorkers"), "enterprise.included_workers_per_seat", enterprise.included_workers_per_seat) +
      number(t("tiers.packSize"), "enterprise.worker_pack_size", enterprise.worker_pack_size) +
      dollars(t("tiers.setupStandardCents"), "enterprise.setup_fees.standard.cents", standard.cents) +
      dollars(t("tiers.setupMinCents"), "enterprise.setup_fees.custom.min_cents", custom.min_cents) +
      dollars(t("tiers.setupMaxCents"), "enterprise.setup_fees.custom.max_cents", custom.max_cents);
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
      dollars(t("seat"), "per_seat_cents", o.per_seat_cents) +
      dollars(t("worker"), "per_worker_cents", o.per_worker_cents) +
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
      dollars(t("currentPrice"), "current_cents", null, false) +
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
        dollars(t("price"), "monthly_cents", x.monthly_cents) +
        (x.team_monthly_cents != null
          ? dollars(t("price.teamSeat"), "team_monthly_cents", x.team_monthly_cents, false)
          : '<details><summary>' + t("price.teamSeat") + "</summary>" +
            dollars(t("price.teamSeat"), "team_monthly_cents", x.team_monthly_cents, false) + "</details>") +
        number(
          t("inherit"),
          "annual_discount_pct",
          x.annual_discount_pct,
          false,
        );
    if (kind === "bundles") {
      const hasFixed = x.fixed_monthly_cents != null || x.team_monthly_cents != null;
      fields +=
        choices(t("included"), "products", [...skus, "core"], x.products) +
        number(t("bundleDiscount"), "bundle_discount_pct", x.bundle_discount_pct) +
        // Both prices are always sent, so an unchanged save keeps them and a blank one is computed again.
        "<details" + (hasFixed ? " open" : "") + "><summary>" + t("price.setFixed") + "</summary>" +
        dollars(t("price.fixedSolo"), "monthly_cents", x.fixed_monthly_cents, false) +
        dollars(t("price.fixedTeam"), "team_monthly_cents", x.team_monthly_cents, false) +
        "<p>" + t("price.fixedHelp") + "</p></details>";
    }
    if (kind === "deals")
      fields =
        input(t("code"), "code", x.code) +
        select(
          t("type"),
          "type",
          ["percent_off", "fixed_amount_off", "free_months", "trial_extension", "lifetime_free_comp"],
          x.type,
        ) +
        (x.type === "fixed_amount_off"
          ? dollars(t("value"), "value", x.value, false)
          : number(t("value"), "value", x.value, false)) +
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
  if (kind === "deals") {
    const type = modal.querySelector('[name="type"]');
    const amount = modal.querySelector('[name="value"]');
    if (type && amount && "value" in type) {
      const syncDealValue = () => {
        amount.step = type.value === "fixed_amount_off" ? "0.01" : "1";
      };
      type.onchange = syncDealValue;
      syncDealValue();
    }
  }
  submit(async (b) => {
    const f = modal.querySelector("form"),
      data = new FormData(f);
    for (const el of f.elements) {
      if (el.type === "number") b[el.name] = el.value === "" ? null : Number(el.value);
      if (el.type === "checkbox")
        b[el.name] = el.closest("fieldset") ? data.getAll(el.name) : el.checked;
    }
    for (const name of Object.keys(b))
      if (moneyField(name) && b[name] != null) b[name] = toCents(b[name]);
    if (kind === "deals" && b.type === "fixed_amount_off" && b.value != null) b.value = toCents(b.value);
    if (act === "quote") {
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
      result.scrollIntoView?.({ block: "nearest" });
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
  }, act === "quote"
    ? { keep: true, pending: "calculating", success: "calculated" }
    : { message: "updated", done: refresh });
}

const confirmed = (key, label = "delete") =>
  BlastoUI.confirmDialog(t(key), { danger: true, confirmLabel: t(label) });
// A failed email still leaves a saved invite. Retrying the write could create another one.
function inviteSaved({ data }) {
  if (data.email_sent) toast(t("signupMailSent"));
  else if (data.email_error) toast(t("signupMailFailed"), "warning");
  else toast(data.request ? t("requestApproved") : t("signupCreated"));
  invitePage = 1;
  return refresh();
}
/** Approves the ticked requests one by one, so that one failure does not stop the others. */
async function approveSelected() {
  const ids = Array.from(root.querySelectorAll("[data-request]:checked"), (box) => box.dataset.request);
  if (!ids.length) return void toast(t("approveSelectedNone"), "info");
  if (!await BlastoUI.confirmDialog(t("approveSelectedConfirm", { total: ids.length }), { confirmLabel: t("approveSelected") })) return;
  return [async () => {
    let sent = 0, unsent = 0, failed = 0;
    for (const id of ids)
      try {
        const { data } = await admin("waitlist/" + id + "/approve", {});
        if (data.email_sent) sent++;
        else unsent++;
      } catch {
        failed++;
      }
    return { sent, unsent, failed };
  }, { pending: "ui.working", done(counts) {
    toast(t("approveSelectedDone", counts), counts.unsent || counts.failed ? "warning" : "success");
    invitePage = 1;
    return refresh();
  } }];
}
/** Buttons that change something and then draw the page again. Some ask first, and an unconfirmed one does nothing. */
const changes = {
  revokeSignup: (id) => [() => admin("invites/" + id + "/revoke", {}), { message: "inviteRevoked" }],
  approveSignup: (id) => [() => admin("waitlist/" + id + "/approve", {}), { done: inviteSaved }],
  approveSelected,
  declineSignup: (id) => [() => admin("waitlist/" + id, { status: "declined" }, "PATCH"), { message: "requestDeclined" }],
  deleteSignup: async (id) => await confirmed("confirmRequest") &&
    [() => admin("waitlist/" + id, undefined, "DELETE"), { pending: "deleting", message: "requestDeleted" }],
  snapshot: () => [() => api("recovery/snapshots", {}), { message: "snapshotCreated" }],
  resume: () => [() => api("migrations/run", {}), { message: "writesResumed" }],
  rollback: async (id) => await confirmed("confirmRollback", "rollback") &&
    [() => api("recovery/rollback", { snapshot_id: id }), { message: "snapshotRestored" }],
  drop: async (id) => await confirmed("confirmTenant") && [async () => {
    await admin("tenants/" + id, undefined, "DELETE");
    BlastoUI.setFormDirty(modal.querySelector("form"), "clean");
    closeModal();
  }, { pending: "deleting", message: "tenantDeleted" }],
  remove: async (kind, id) => await confirmed("confirmItem") &&
    [() => admin("billing/" + kind + "/" + id, undefined, "DELETE"), { pending: "deleting", message: "deleted" }],
  delete: async (id) => await confirmed("confirmCode") &&
    [() => admin("codes/" + id, undefined, "DELETE"), { pending: "deleting", message: "deleted" }],
  14: (id) => extend(id, 14),
  30: (id) => extend(id, 30),
  active: (id) => setStatus(id, "active"),
  suspended: (id) => setStatus(id, "suspended"),
  revoked: async (id) => await confirmed("confirmLicense", "revoke") && setStatus(id, "revoked"),
};
function extend(id, days) {
  const send_email = $("#send-extension").checked;
  return [() => admin("licenses/" + id + "/extend", { days, send_email }), {
    message: (r) => r.delivery ? t("extendedMail", { status: t(r.delivery) }) : t("extended"),
  }];
}
const setStatus = (id, status) =>
  [() => admin("licenses/" + id + "/status", { status }), { message: "license." + status }];
const copyText = (button, text) =>
  perform(button, () => navigator.clipboard.writeText(text), { success: "copied", message: "copied" });

document.onclick = async (e) => {
  const button = e.target.closest("[data-act]");
  const a = button?.dataset.act;
  if (!a) return;
  const [act, id, item] = a.split(":");
  try {
    if (Object.hasOwn(changes, act)) {
      const change = await changes[act](id, item);
      if (change) await perform(button, change[0], { done: refresh, ...change[1] });
      return;
    }
    if (act === "newInvoice") return newInvoice();
    if (act === "invoice") {
      const label = t("inv.action." + item);
      show(label, form("<p>" + t("inv.confirm") + "</p>" +
        (item === "mark-paid" ? input(t("inv.reference"), "payment_reference", "", "text", "") : ""), label));
      return submit(b => admin("invoices/" + id + "/" + item, b), { done: refresh, message: "ui.savedNow" });
    }
    if (act === "sso")
      return await perform(button, async () => location.assign(security.sso_login_url), { success: "ssoOpening" });
    if (act === "newInvite") {
      show(t("newInvite"), form(
        field(t("customInvite"), "code", "text", 'maxlength="128"') +
        field(t("inviteEmail"), "email", "email", "") +
        field(t("maxUses"), "max_uses", "number", 'required min="1" value="1"') +
        field(t("expiryDays"), "expires_in_days", "number", 'min="1" max="36500"') +
        field(t("notes"), "note", "text", ""), t("newInvite")));
      return submit((b) => admin("invites", {
        code: b.code.trim() || undefined, max_uses: Number(b.max_uses),
        expires_in_days: Number(b.expires_in_days) || undefined, note: b.note,
        email: b.email.trim() || undefined,
      }), { done: inviteSaved });
    }
    if (act === "invitePrev" || act === "inviteNext") {
      const page = Math.max(1, invitePage + (act === "inviteNext" ? 1 : -1));
      return await perform(button, () => render(page));
    }
    if (act === "copySignup")
      return await copyText(button, button.closest("tr").querySelector("code").textContent);
    if (act === "close") return await leaveModal();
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
        ) + (id ? '<div class="subsection">' + btn(t("deleteTenant"), "drop:" + id, "danger") + "</div>" : ""),
      );
      return submit((b) => {
        b.instance_urls = {};
        for (const k of urls) {
          if (b[k]) b.instance_urls[k] = b[k];
          delete b[k];
        }
        return admin("tenants" + (id ? "/" + id : ""), b, id ? "PATCH" : "POST");
      }, { message: "tenantSaved", done: refresh });
    }
    if (act === "logout")
      return await perform(button, () => {
        clearApps();
        return api("auth/logout", {});
      }, {
        pending: "signingOut",
        done: ({ logout_url }) => { logout_url ? location.assign(logout_url) : location.reload(); },
      });
    if (["edit", "policy", "quote", "tiers"].includes(act)) return billingDialog(act, id, item);
    if (["trial", "free_comp", "invite"].includes(act)) return issue(act);
    if (act === "tab") {
      current = Number(id);
      clearToasts();
      // Move the selection at once. The page follows when its data arrives.
      for (const tab of root.querySelectorAll?.('[data-act^="tab:"]') ?? [])
        tab.toggleAttribute("aria-current", false);
      button.setAttribute?.("aria-current", "page");
      await refresh();
      globalThis.scrollTo?.(0, 0);
      return;
    }
    if (act === "totp") {
      const enable = !security.totp_enabled;
      const open = (setup) => {
        show(
          enable ? t("configure") : t("disable"),
          form(
            (setup
              ? "<p>" + t("secret") + "</p><pre>" + esc(setup.secret) + "</pre>"
              : "") + otp(),
            enable ? t("enable") : t("disable"),
          ),
        );
        submit((b) => api("auth/totp/" + (enable ? "enable" : "disable"), b), {
          pending: "ui.working", message: enable ? "factorEnabled" : "factorDisabled", done: start,
        });
      };
      if (enable) await perform(button, () => api("auth/totp/setup", {}), { done: open, resetMs: 0 });
      else open();
      return;
    }
    if (act === "copy" || act === "key")
      return await copyText(button, act === "key"
        ? licenses.find((l) => l.id === id).license_key
        : codes.find((c) => c.id === id).code);
  } catch (error) {
    toastError(error);
  }
};
const device = [...(navigator.languages || []), navigator.language || ""]
  .map(tag => tag.toLowerCase().split("-")[0]).find(k => Object.hasOwn(locales, k));
async function openDashboard() {
  let language = languageKnown ? pageLanguage : device || pageLanguage;
  try {
    await loadCopy(language);
  } catch {
    language = pageLanguage;
  }
  setLanguage(language);
  BlastoUI.initTheme({ onChange: saveTheme });
  await start();
}
openDashboard();
`);
