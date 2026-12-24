import { catalogs, translate } from "./i18n.ts";
import type { Language } from "./languages.ts";

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The page that the stack installer opens in the browser of the customer. */
export function renderDevice(language: Language, requested: string, siteKey = "") {
  const code = /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(requested) ? requested : "";
  const t = (key: keyof typeof catalogs.en) => escape(translate(language, key));
  const languages = (Object.keys(catalogs) as Language[]).map((lang) => lang === language
    ? `<span lang="${lang}" aria-current="true">${t(lang)}</span>`
    : `<a lang="${lang}" href="/device?code=${code}&amp;lang=${lang}">${t(lang)}</a>`).join(" ");
  const result = (id: string, title: string, hint: string, visible = false) =>
    `<section id="${id}"${visible ? "" : " hidden"}><h1 tabindex="-1" id="${id}-title">${title}</h1><p>${hint}</p></section>`;
  return `<!doctype html>
<html lang="${language}" dir="ltr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${t("installer.title")}</title>
<style>
:root { color-scheme: light dark; --bg: #f7f6f2; --card: #fffefa; --accent: #ad4828; --on-accent: #fffefa; --ink: #272420; --muted: #706b61; --line: #e3dfd6; }
@media (prefers-color-scheme: dark) {
  :root { --bg: #1f1e1d; --card: #282725; --accent: #f29a75; --on-accent: #1f1e1d; --ink: #f7f6f2; --muted: #bdb6aa; --line: #44413d; }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; min-height: 100vh; display: grid; place-content: center; padding: 24px 16px; background: var(--bg); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
main { width: min(440px, calc(100vw - 32px)); background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 28px; }
.brand { display: flex; align-items: center; gap: 10px; font-weight: 750; font-size: 19px; margin-bottom: 24px; }
.brand svg { width: 34px; height: 34px; color: #ad4828; }
h1 { font-size: 24px; line-height: 1.25; margin: 0 0 12px; outline: none; }
p { margin: 0 0 14px; color: var(--muted); }
#device { display: block; font: 700 28px/1.2 ui-monospace, monospace; letter-spacing: 2px; text-align: center; padding: 14px; margin-bottom: 14px; border: 1px solid var(--line); border-radius: 10px; }
label { display: block; font-weight: 600; margin-bottom: 6px; }
input { width: 100%; font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--muted); border-radius: 10px; padding: 11px 12px; margin-bottom: 14px; }
#code { font-size: 22px; letter-spacing: 3px; }
button { width: 100%; font: inherit; font-weight: 650; cursor: pointer; border: 1px solid var(--line); border-radius: 10px; padding: 11px 16px; margin-bottom: 10px; background: none; color: var(--ink); }
.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
.link { width: auto; border: 0; padding: 4px 0; color: var(--accent); }
button:disabled { opacity: .6; cursor: default; }
a { color: var(--accent); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.auth-error { display: flex; align-items: flex-start; gap: 12px; margin: 0 0 14px; padding: 16px 18px; border: 3px solid #7f1d1d; border-radius: 12px; background: #b91c1c; color: #fff; font-size: 18px; font-weight: 700; line-height: 1.35; box-shadow: 0 0 0 3px #fecaca; }
.auth-error[hidden] { display: none !important; }
.auth-error svg { width: 28px; height: 28px; flex: 0 0 28px; }
.auth-error strong, .auth-error span { color: #fff; }
.auth-error strong { display: block; font-size: 18px; font-weight: 800; }
.auth-error span { display: block; margin-top: 6px; font-size: 16px; font-weight: 700; }
.cf-turnstile { margin: 0 0 14px; }
#address { color: var(--ink); overflow-wrap: anywhere; }
footer { display: flex; justify-content: center; gap: 16px; margin-top: 16px; font-size: 14px; }
</style>${siteKey ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ""}</head><body><main>
<div class="brand"><svg viewBox="0 0 36 36" aria-hidden="true"><rect width="36" height="36" rx="10" fill="currentColor"/><path fill="#fffefa" d="M11 7h10a6 6 0 0 1 3 11 6 6 0 0 1-3 11H11l5-9h5a2 2 0 0 0 0-4h-5zm-2 9h5l-5 9z"/></svg>Blasto</div>
<section id="active"${code ? "" : " hidden"}>
<h1>${t("installer.title")}</h1>
<p>${t("installer.check")}</p>
<strong id="device">${code}</strong>
<p>${t("installer.warning")}</p>
<form id="email-form"><label for="email">${t("installer.email")}</label>
<input id="email" type="email" autocomplete="email" maxlength="254" required>
${siteKey ? `<div class="cf-turnstile" data-sitekey="${escape(siteKey)}" data-action="device_code"></div>` : ""}
<button class="primary" id="send">${t("installer.sendCode")}</button></form>
<form id="code-form" hidden><p>${t("installer.sent")} <strong id="address"></strong></p>
<label for="code">${t("installer.code")}</label>
<input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="12" required>
${siteKey ? `<div class="cf-turnstile" data-sitekey="${escape(siteKey)}" data-action="device_approve"></div>` : ""}
<button class="primary" id="connect">${t("installer.connect")}</button>
<button class="link" type="button" id="again">${t("installer.again")}</button></form>
<div id="error" class="auth-error" role="alert" aria-live="assertive" tabindex="-1" hidden><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2 1 21h22L12 2zm1 14h-2v2h2v-2zm0-8h-2v6h2V8z"/></svg><div><strong>${t("loginFailed")}</strong><span id="error-text"></span></div></div>
<button type="button" id="decline">${t("installer.decline")}</button>
<p id="signup">${t("installer.noAccount")} <a href="https://blasto.dev/signup/?lang=${language}" target="_blank" rel="noopener">${t("installer.signup")}</a></p>
</section>
${result("connected", t("installer.connected"), t("installer.connectedHint"))}
${result("declined", t("installer.declined"), t("installer.declinedHint"))}
${result("expired", t("installer.expired"), t("installer.expiredHint"), !code)}
</main><footer>${languages}</footer>
<script>
const $ = (id) => document.getElementById(id);
const failed = ${JSON.stringify(translate(language, "requestFailed")).replaceAll("<", "\\u003c")};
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
async function send(action, body, form) {
  clearError();
  for (const button of buttons) button.disabled = true;
  try {
    const token = turnstileToken(form);
    const response = await fetch("/api/v1/installer/device/" + action, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_code: "${code}", locale: "${language}", ...body,
        ...(token ? { "cf-turnstile-response": token } : {}) }),
    });
    const result = await response.json();
    if (response.ok) return true;
    if (result.error === "INSTALLER_LINK_INVALID") finish("expired");
    else showError(result.message || failed);
  } catch {
    showError(failed);
  } finally {
    resetTurnstile(form);
    for (const button of buttons) button.disabled = false;
  }
  return false;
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
$("email-form").onsubmit = async (event) => {
  event.preventDefault();
  if (!await send("code", { email: $("email").value }, $("email-form"))) return;
  $("address").textContent = $("email").value;
  step(true);
};
$("code-form").onsubmit = async (event) => {
  event.preventDefault();
  if (await send("approve", { code: $("code").value }, $("code-form"))) finish("connected");
};
$("again").onclick = () => step(false);
$("decline").onclick = async () => {
  if (await send("decline", {}, null)) finish("declined");
};
</script></body></html>`;
}
