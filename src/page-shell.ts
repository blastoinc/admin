import { appSwitcherStyles } from "./app-switcher-ui.ts";
import { blastoUiStyles, themeHeadSnippet } from "./blasto-ui.ts";
import { catalogs } from "./i18n.ts";
import type { Language } from "./languages.ts";
import { topbarStyles } from "./topbar.ts";

/** Attributes that give a page the Admin accent. The shared styles select on data-module. */
const moduleAttributes = 'data-module="admin" data-blasto-module="admin"';

/** Opens a page up to its own styles. The theme script stays first so that nothing paints before it. */
export function pageStart(language: Language, title: string, meta = "") {
  return `<!doctype html>
<html lang="${language}" dir="ltr" ${moduleAttributes}><head>${themeHeadSnippet.trimEnd()}
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">${meta}<title>${title}</title>
<style>
${blastoUiStyles}
${appSwitcherStyles}
${topbarStyles}
:root { --blasto-topbar-h: 56px; }
body { display: flow-root; margin: 0; }</style>`;
}

let snippetHash: Promise<string> | undefined;
/** CSP source for the theme script on pages that allow no other script. */
export function themeScriptSource() {
  return snippetHash ??= (async () => {
    const code = themeHeadSnippet.split("<script>")[1].split("</script>")[0];
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
    return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
  })();
}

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
.auth-error svg { width: 28px; height: 28px; flex: 0 0 28px; }
.auth-error > div { min-width: 0; }
.auth-error strong, .auth-error .auth-error-text { display: block; color: #fff; }
.auth-error strong { font-weight: 800; }
.auth-error .auth-error-text { margin: 6px 0 0; font-size: 16px; }
`;

/** The card of the sign-in, installer and sign-in error pages. */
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
