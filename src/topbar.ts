import { switcherMenuRows, type SwitcherApp } from "./app-switcher.ts";
import { catalogs } from "./i18n.ts";
import type { Language } from "./languages.ts";

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The three lines of the mobile menu button. */
export const menuIconPath = "M4 7h16M4 12h16M4 17h16";

// The bar, the switcher and the sheet come from the shared Blasto UI. Only Admin's additions are here.
export const topbarStyles = String.raw`
.blasto-topbar-brand > img { max-width: none; } /* keeps the logo at 24px when the title is cut off */
.sheet-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
.sheet-head h2 { margin: 0; font: 600 var(--blasto-text-card-title)/var(--blasto-leading-tight) var(--blasto-font-heading); }
`;

function menuRows(language: Language, resolved: SwitcherApp[], menu: boolean) {
  const t = catalogs[language] as Record<string, string>;
  return switcherMenuRows(resolved.map((app) => ({
    ...app,
    description: t["switcher_desc_" + app.id] ?? "",
  })), menu);
}

/** Shared top bar and mobile menu of the pages that work without a signed-in operator. */
export function renderTopbar(language: Language, resolved: SwitcherApp[] = []) {
  const t = catalogs[language];
  const menu = escape(t.menu), apps = escape(t.switcher_menu_label);
  return `<header class="blasto-topbar">` +
    `<button type="button" class="icon-btn blasto-topbar-menu" id="menu" aria-controls="nav-sheet" aria-expanded="false" aria-label="${menu}">` +
    `<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="${menuIconPath}"/></svg></button>` +
    `<div class="blasto-app-switcher"><button type="button" class="blasto-app-switcher-btn" data-blasto-app-switcher aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-menu" aria-label="${escape(t.switcher_aria_label)}"></button>` +
    `<div class="blasto-app-menu" id="blasto-app-menu" role="menu" aria-label="${apps}" hidden>${menuRows(language, resolved, true)}</div></div>` +
    `<a class="blasto-topbar-brand" href="/"><img src="/app-icons/admin.svg" alt=""><span class="blasto-topbar-name">Blasto Admin</span></a>` +
    `<span class="blasto-topbar-spacer"></span></header>` +
    `<div class="blasto-nav-sheet" id="nav-sheet" aria-label="${menu}" hidden><div class="sheet-head"><h2>${menu}</h2>` +
    `<button type="button" class="icon-btn" data-blasto-nav-close aria-label="${escape(t.close)}">✕</button></div>` +
    `<div class="blasto-app-list" data-blasto-app-list role="group" aria-label="${apps}">${menuRows(language, resolved, false)}</div></div>`;
}

/** Connects the bar of renderTopbar. Run it after the shared Blasto UI script. */
export const topbarScript = (resolved: SwitcherApp[] = []) => `
BlastoUI.initNavSheet();
BlastoUI.initAppSwitcher({ apps: ${JSON.stringify(resolved).replaceAll("<", "\\u003c")}, iconBase: "/app-icons/" });
`;
