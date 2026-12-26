import { blastoUiScript } from "./blasto-ui.ts";
import { catalogs, translate } from "./i18n.ts";
import type { Language } from "./languages.ts";
import { authCardStyles, authErrorStyles, pageStart, uiStrings } from "./page-shell.ts";
import type { SwitcherApp } from "./app-switcher.ts";
import { renderTopbar, topbarScript } from "./topbar.ts";

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The page that the stack installer opens in the browser of the customer. */
export function renderDevice(language: Language, requested: string, siteKey = "", apps: SwitcherApp[] = []) {
  const code = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(requested) ? requested : "";
  const t = (key: keyof typeof catalogs.en) => escape(translate(language, key));
  const languages = (Object.keys(catalogs) as Language[]).map((lang) => lang === language
    ? `<span lang="${lang}" aria-current="true">${t(lang)}</span>`
    : `<a lang="${lang}" href="/device?code=${code}&amp;lang=${lang}">${t(lang)}</a>`).join(" ");
  const result = (id: string, title: string, hint: string, visible = false) =>
    `<section id="${id}"${visible ? "" : " hidden"}><h1 tabindex="-1" id="${id}-title">${title}</h1><p>${hint}</p></section>`;
  const json = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
  return `${pageStart(language, t("installer.title"), '<meta name="robots" content="noindex">')}
<style>
${authCardStyles}${authErrorStyles}
body { font-size: 16px; }
.brand { display: flex; align-items: center; gap: 10px; font: 700 19px/1.2 var(--blasto-font-display); }
.brand svg { width: 34px; height: 34px; flex: none; color: #ad4828; }
h1:focus { outline: none; }
#device {
  display: block; margin-bottom: 14px; padding: 14px; text-align: center;
  font: 700 clamp(22px, 8vw, 28px)/1.2 var(--blasto-font-mono); letter-spacing: 2px;
  background: var(--blasto-module-soft); color: var(--blasto-module-accent-text);
  border: 1px solid var(--blasto-module-border); border-radius: var(--blasto-radius-md);
}
label { display: block; font-weight: 600; margin-bottom: 6px; }
input {
  width: 100%; min-height: 44px; margin-bottom: 14px; padding: 8px 12px; font: 16px/1.5 var(--blasto-font-body);
  background: var(--blasto-surface); color: var(--ink); border: 1px solid var(--blasto-line-strong);
}
#code { font: 22px/1.4 var(--blasto-font-mono); letter-spacing: 3px; }
.btn { width: 100%; margin-bottom: 10px; }
/* The banner reports the error, so the inline copy stays out of view. */
#button-error { display: none; }
.cf-turnstile { margin: 0 0 14px; }
#address { color: var(--ink); overflow-wrap: anywhere; }
footer { display: flex; justify-content: center; gap: 16px; padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px)); }
footer > * { display: inline-flex; align-items: center; min-height: 44px; }
footer a { color: var(--blasto-accent-text); }
</style>${siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ""}</head><body>
${renderTopbar(language, apps)}
<main class="auth">
<div class="brand"><svg viewBox="0 0 36 36" aria-hidden="true"><rect width="36" height="36" rx="10" fill="currentColor"/><path fill="#fffefa" d="M11 7h10a6 6 0 0 1 3 11 6 6 0 0 1-3 11H11l5-9h5a2 2 0 0 0 0-4h-5zm-2 9h5l-5 9z"/></svg>Blasto</div>
<section id="active"${code ? "" : " hidden"}>
<h1>${t("installer.title")}</h1>
<p>${t("installer.check")}</p>
<strong id="device">${code}</strong>
<p>${t("installer.warning")}</p>
<form id="email-form"><label for="email">${t("installer.email")}</label>
<input id="email" type="email" autocomplete="email" maxlength="254" required>
${siteKey ? `<div class="cf-turnstile" data-sitekey="${escape(siteKey)}" data-action="device_code"></div>` : ""}
<button class="btn btn-primary" id="send">${t("installer.sendCode")}</button></form>
<form id="code-form" hidden><p>${t("installer.sent")} <strong id="address"></strong></p>
<label for="code">${t("installer.code")}</label>
<input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required>
${siteKey ? `<div class="cf-turnstile" data-sitekey="${escape(siteKey)}" data-action="device_approve"></div>` : ""}
<button class="btn btn-primary" id="connect">${t("installer.connect")}</button>
<button class="btn btn-ghost" type="button" id="again">${t("installer.again")}</button></form>
<div id="error" class="auth-error" role="alert" aria-live="assertive" tabindex="-1" hidden><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2 1 21h22L12 2zm1 14h-2v2h2v-2zm0-8h-2v6h2V8z"/></svg><div><strong>${t("loginFailed")}</strong><span class="auth-error-text" id="error-text"></span></div></div>
<div id="button-error"></div>
<button class="btn btn-secondary" type="button" id="decline">${t("installer.decline")}</button>
<p id="signup">${t("installer.noAccount")} <a href="https://blasto.dev/signup/?lang=${language}" target="_blank" rel="noopener">${t("installer.signup")}</a></p>
</section>
${result("connected", t("installer.connected"), t("installer.connectedHint"))}
${result("declined", t("installer.declined"), t("installer.declinedHint"))}
${result("expired", t("installer.expired"), t("installer.expiredHint"), !code)}
</main><footer>${languages}</footer>
<script data-blasto-ui>
${blastoUiScript}</script>
<script>
const $ = (id) => document.getElementById(id);
const failed = ${json(translate(language, "requestFailed"))};
BlastoUI.setStrings(${json(uiStrings(language))});
BlastoUI.initTheme();
const buttons = ["send", "connect", "again", "decline"].map($);
function turnstileToken(form) {
  return form?.querySelector?.('[name="cf-turnstile-response"]')?.value || "";
}
function resetTurnstile(form) {
  const widget = form?.querySelector?.(".cf-turnstile");
  if (widget && globalThis.turnstile) globalThis.turnstile.reset(widget);
}
function showError(message) {
  $("error").hidden = false;
  $("error-text").textContent = message;
  $("error").scrollIntoView?.({ block: "center", inline: "nearest" });
  $("error").focus?.();
}
function clearError() {
  $("error").hidden = true;
  $("error-text").textContent = "";
}
/** Runs one step under the shared button states. The other buttons wait, and the banner shows a failure. */
async function send(button, action, body, form, pendingLabel, done) {
  clearError();
  const others = buttons.filter((other) => other !== button);
  for (const other of others) other.disabled = true;
  await BlastoUI.runAction(button, async () => {
    let result;
    try {
      const token = turnstileToken(form);
      const response = await fetch("/api/v1/installer/device/" + action, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_code: "${code}", locale: "${language}", ...body,
          ...(token ? { "cf-turnstile-response": token } : {}) }),
      });
      result = await response.json();
      if (response.ok) return done;
    } catch {
      throw new Error(failed);
    } finally {
      resetTurnstile(form);
      for (const other of others) other.disabled = false;
    }
    if (result.error === "INSTALLER_LINK_INVALID") return () => finish("expired");
    throw new Error(result.message || failed);
  }, {
    pendingLabel, errorBox: $("button-error"),
    onSuccess: (next) => next(), onError: (error) => showError(error.message),
  });
}
function finish(view) {
  $("active").hidden = true;
  $(view).hidden = false;
  $(view + "-title").focus();
}
function step(entering) {
  clearError();
  $("email-form").hidden = entering;
  $("code-form").hidden = !entering;
  $("code").value = "";
  $(entering ? "code" : "email").focus();
}
$("email-form").onsubmit = (event) => {
  event.preventDefault();
  return send($("send"), "code", { email: $("email").value }, $("email-form"), ${json(translate(language, "sendingCode"))}, () => {
    $("address").textContent = $("email").value;
    step(true);
  });
};
$("code-form").onsubmit = (event) => {
  event.preventDefault();
  return send($("connect"), "approve", { code: $("code").value }, $("code-form"), ${json(translate(language, "connecting"))},
    () => finish("connected"));
};
$("again").onclick = () => step(false);
$("decline").onclick = () => send($("decline"), "decline", {}, null, undefined, () => finish("declined"));${topbarScript(apps)}</script></body></html>`;
}
