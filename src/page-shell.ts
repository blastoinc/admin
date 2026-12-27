import { asset, assetAddress } from "./assets.ts";
import { blastoFonts, blastoFontStyles, blastoUiScript, blastoUiStyles, themeHeadSnippet } from "./blasto-ui.ts";
import { catalogs } from "./i18n.ts";
import type { Language } from "./languages.ts";
import { topbarStyles } from "./topbar.ts";

/** Attributes that give a page the Admin accent. The shared styles select on data-module. */
const moduleAttributes = 'data-module="admin" data-blasto-module="admin"';

const sharedStyles = `${blastoUiStyles}
${topbarStyles}
body { display: flow-root; margin: 0; }`;
asset("blasto-ui.css", blastoFontStyles + sharedStyles);
for (const [name, font] of Object.entries(blastoFonts))
  asset("fonts/" + name, Uint8Array.from(atob(font), (char) => char.charCodeAt(0)));
asset("blasto-ui.js", blastoUiScript);
export const styleLink = (name: string) => `<link rel="stylesheet" href="${assetAddress(name)}">`;
export const uiScriptTag = () => `<script data-blasto-ui src="${assetAddress("blasto-ui.js")}"></script>`;

/**
 * Opens a page up to its own styles. The theme script stays first so that nothing paints before it.
 * The sign-in error page keeps the shared styles inline because its policy allows no file.
 */
export function pageStart(language: Language, title: string, meta = "", inline = false) {
  return `<!doctype html>
<html lang="${language}" dir="ltr" ${moduleAttributes}><head>${themeHeadSnippet.trimEnd()}
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">${meta}<title>${title}</title>
<link rel="icon" type="image/svg+xml" href="/app-icons/admin.svg">
${inline ? `<style>\n${sharedStyles}</style>` : styleLink("blasto-ui.css")}`;
}

/** CSP source for one inline script, on pages that allow no other script. */
export async function scriptSource(code: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
}
export const themeScriptSource = () =>
  scriptSource(themeHeadSnippet.split("<script>")[1].split("</script>")[0]);

/** The copy of the shared components, from the "ui." keys of the catalog. */
export const uiStrings = (language: Language) => Object.fromEntries(
  Object.entries(catalogs[language])
    .filter(([key]) => key.startsWith("ui."))
    .map(([key, value]) => [key.slice(3), value]),
);

/** The high-contrast banner of every failed sign-in, the same in both themes. */
export const authErrorStyles = `
.auth-error {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin: 18px 0;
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
.blasto-signin-card > .auth-error { margin: 0; }
.auth-error svg { width: 28px; height: 28px; flex: 0 0 28px; }
.auth-error > div { min-width: 0; }
.auth-error strong, .auth-error .auth-error-text { display: block; color: #fff; }
.auth-error strong { font-weight: 800; }
.auth-error .auth-error-text { margin: 6px 0 0; font-size: 16px; }
`;

/** The card of the installer page. */
export const authCardStyles = `
.auth {
  width: min(440px, calc(100% - 32px));
  margin: max(24px, 10vh) auto 24px;
  padding: 28px;
  background: var(--blasto-card-gradient);
  border: 1px solid var(--blasto-card-line);
  border-radius: var(--blasto-radius-card);
  box-shadow: var(--blasto-shadow-raised);
}
.auth h1 {
  margin: 24px 0 8px;
  font: 700 var(--blasto-text-page-title)/var(--blasto-leading-tight) var(--blasto-font-display);
  letter-spacing: -0.025em;
}
.auth p { margin: 0 0 14px; color: var(--muted); }
.auth a { color: var(--blasto-accent-text); font-weight: 600; }
.auth .btn-primary { width: 100%; }
@media (max-width: 479px) { .auth { padding: 20px; } }
`;
