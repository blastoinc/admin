import { switcherMenuRows, type SwitcherApp } from "./app-switcher.ts";
import { catalogs } from "./i18n.ts";
import type { Language } from "./languages.ts";

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export const switcherGridIcon = '<svg class="app-grid" aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="currentColor"><circle cx="4" cy="4" r="1.6"/><circle cx="10" cy="4" r="1.6"/><circle cx="16" cy="4" r="1.6"/><circle cx="4" cy="10" r="1.6"/><circle cx="10" cy="10" r="1.6"/><circle cx="16" cy="10" r="1.6"/><circle cx="4" cy="16" r="1.6"/><circle cx="10" cy="16" r="1.6"/><circle cx="16" cy="16" r="1.6"/></svg>';

export const topbarStyles = String.raw`
:root { --blasto-topbar-h: 56px; }
.blasto-topbar { min-height: calc(var(--blasto-topbar-h) + env(safe-area-inset-top, 0px)); }
.blasto-topbar > #apps { display: flex; flex: none; flex-shrink: 0; align-items: center; }
.blasto-topbar > .blasto-topbar-nav {
  display: flex; flex: 1 1 0; min-width: 0; align-items: center; gap: 2px;
  overflow-x: auto; scrollbar-width: thin;
}
.blasto-topbar > .blasto-topbar-end { display: flex; align-items: center; gap: 4px; margin-left: auto; }
.blasto-topbar-signout {
  flex: none; min-height: 44px; padding: 0 12px; border: 0; border-radius: var(--blasto-radius-md);
  background: transparent; color: var(--ink); font: 600 14px/1.2 var(--blasto-font-body); cursor: pointer;
}
.blasto-topbar-signout:hover { background: var(--blasto-surface-hover); }
@media (max-width: 479px) {
  .blasto-topbar { gap: 4px; }
  .blasto-topbar-signout { padding: 0 8px; }
}
`;

function menuRows(language: Language, resolved: SwitcherApp[]) {
  const t = catalogs[language] as Record<string, string>;
  return switcherMenuRows(resolved.map((app) => ({
    ...app,
    description: t["switcher_desc_" + app.id] ?? "",
  })));
}

/** Shared sticky top bar: switcher, product slot, optional Sign out. */
export function renderTopbar(
  language: Language,
  resolved: SwitcherApp[] = [],
  { signedIn = false, nav = "", signOut = "" } = {},
) {
  const t = catalogs[language];
  return '<header class="blasto-topbar"><div id="apps">' +
    '<button type="button" class="app-mark" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="' +
    escape(t.switcher_aria_label) + '">' + switcherGridIcon + "</button>" +
    '<div hidden role="menu" id="blasto-app-switcher-menu" aria-label="' + escape(t.switcher_menu_label) + '">' +
    menuRows(language, resolved) + "</div></div>" +
    '<div class="blasto-topbar-nav">' + nav + "</div>" +
    '<div class="blasto-topbar-end">' +
    (signedIn ? (signOut || '<button type="button" class="blasto-topbar-signout" id="sign-out">' + escape(t.logout) + "</button>") : "") +
    "</div></header>";
}

export const topbarScript = String.raw`
(function () {
  const host = document.getElementById?.("apps") || document.querySelector?.("#apps");
  const menu = document.getElementById?.("blasto-app-switcher-menu") || document.querySelector?.("#blasto-app-switcher-menu");
  const trigger = host?.querySelector?.("button.app-mark, button");
  if (!host || !menu || !trigger) return;
  const allRows = () => [...(menu.querySelectorAll?.(".app-row") || [])];
  const rows = () => allRows().filter((row) => row.getAttribute?.("aria-disabled") !== "true");
  function closeMenu() {
    menu.hidden = true;
    trigger.setAttribute?.("aria-expanded", "false");
  }
  function openMenu() {
    menu.hidden = false;
    trigger.setAttribute?.("aria-expanded", "true");
    rows()[0]?.focus?.();
  }
  trigger.onclick = () => menu.hidden ? openMenu() : closeMenu();
  document.addEventListener?.("keydown", (event) => {
    if (event.key === "Escape" && !menu.hidden) {
      closeMenu();
      trigger.focus?.();
    }
  });
  document.addEventListener?.("click", (event) => {
    if (!menu.hidden && !host.contains?.(event.target)) closeMenu();
  }, true);
  menu.addEventListener?.("keydown", (event) => {
    const items = rows();
    const i = items.indexOf(event.target);
    if (event.key === "Escape" || event.key === "Tab") {
      closeMenu();
      if (event.key === "Escape") trigger.focus?.();
      return;
    }
    const next = { ArrowDown: (i + 1) % items.length, ArrowUp: (i + items.length - 1) % items.length, Home: 0, End: items.length - 1 }[event.key];
    if (Number.isInteger(next)) {
      event.preventDefault?.();
      items[next]?.focus?.();
    }
  });
})();
`;

let scriptHash: Promise<string> | undefined;
export function topbarScriptSource() {
  return scriptHash ??= (async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(topbarScript));
    return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
  })();
}
