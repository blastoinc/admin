import { appIcons } from "./app-icons.ts";
import { webApps } from "./app-switcher.ts";
import { switcherGridIcon } from "./topbar.ts";

export const appSwitcherStyles = String.raw`
#apps { position:relative; min-width:44px; max-width:none; flex:none; flex-shrink:0 }
.blasto-topbar > #apps { display:flex; flex:none; flex-shrink:0; align-items:center }
.blasto-app-icon { width:20px; height:20px; flex:none; display:block; border-radius:var(--blasto-radius-tile) }
:root[data-theme="dark"] .blasto-app-icon { box-shadow:0 0 0 1px rgba(169, 167, 157, 0.70) }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) .blasto-app-icon { box-shadow:0 0 0 1px rgba(169, 167, 157, 0.70) }
}
#apps svg { flex:none; color:var(--muted) }
#apps .app-mark, .blasto-app-brand {
  display:flex; align-items:center; justify-content:center; gap:8px;
  min-width:44px; min-height:44px; width:44px; height:44px; max-width:none; flex:none;
  padding:0; border:1px solid transparent; border-radius:var(--blasto-radius-md);
  font:600 14px/20px var(--blasto-font-body); color:var(--ink); background:transparent
}
.blasto-app-brand { cursor:default }
#apps .app-name { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
#apps .app-mark { cursor:pointer; transition:background-color 120ms ease-out }
#apps .app-mark svg.app-grid { color:var(--ink) }
#apps .app-mark:hover, #apps .app-row:hover { background:var(--blasto-surface-hover) }
#apps .app-mark:active { background:var(--blasto-module-soft) }
#apps .app-mark[aria-expanded=true] { background:var(--blasto-module-soft); border-color:var(--blasto-module-border) }
#apps [aria-expanded=true] svg.app-grid { color:var(--blasto-module-accent-text) }
#blasto-app-switcher-menu, #apps dialog {
  background:var(--blasto-surface-raised); border:1px solid var(--blasto-line-strong); box-shadow:var(--blasto-shadow-overlay)
}
#blasto-app-switcher-menu {
  position:absolute; top:calc(100% + 6px); left:0; z-index:1000;
  width:min(320px, calc(100vw - 16px)); max-height:calc(100vh - 72px); max-height:calc(100dvh - 72px);
  overflow:auto; padding:6px; border-radius:var(--blasto-radius-card)
}
.app-heading { padding:6px 10px 4px; color:var(--muted); font-size:11px; font-weight:600; letter-spacing:var(--blasto-tracking-eyebrow); text-transform:uppercase }
#apps .app-row {
  display:flex; align-items:center; gap:10px; min-height:48px; width:100%; padding:8px 10px; text-align:left; cursor:pointer;
  background:transparent; color:var(--ink); border:0; border-radius:var(--blasto-radius-md); font:500 14px/1.2 var(--blasto-font-body)
}
#apps .app-copy { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1 1 auto }
#apps .app-name { font-weight:600 }
#apps .app-desc { color:var(--muted); font-size:12px; font-weight:500; white-space:normal; overflow:visible }
#blasto-app-switcher-menu .app-row + .app-row { margin-top:2px }
#apps .app-row[aria-checked=true] { background:var(--blasto-module-soft); font-weight:600 }
#apps .app-row svg { margin-left:auto; color:var(--blasto-module-accent-text) }
#apps .app-row:focus-visible, #apps .app-row[aria-selected=true] { outline:2px solid var(--blasto-focus); outline-offset:-2px }
#apps .app-row[aria-selected=true] { background:var(--blasto-module-soft) }
#apps small { display:none; align-items:center; justify-content:space-between; margin-top:6px; padding:6px 10px; border-top:1px solid var(--line) }
#apps kbd {
  flex: none; white-space: nowrap; font:11px var(--blasto-font-mono);
  color:var(--muted); border:1px solid var(--muted); border-radius:4px; padding:1px 5px
}
#apps dialog {
  z-index:1101; width:480px; max-width:calc(100vw - 32px); padding:0; border-radius:var(--blasto-radius-lg);
  margin:max(48px,12vh) auto 0; max-height:none; overflow:hidden
}
#apps dialog::backdrop { z-index:1100 }
.jump-search { display:flex; align-items:center; height:52px; padding:0 16px; gap:10px; border-bottom:1px solid var(--line) }
#apps input { min-width:0; min-height:44px; margin:0; border:0; padding:0; background:transparent; font-size:16px; outline:none }
#apps input::placeholder { color:var(--muted); opacity:1 }
#jump-list { padding:6px; overflow:auto; max-height:calc(100vh - max(48px,12vh) - 70px) }
#jump-list:empty { display:none }
#apps #jump-list .app-row { padding:0 12px; gap:12px }
#apps [role=status]:not(.sr-only) { text-align:center; padding:16px; color:var(--muted); font-size:14px }
#apps dialog:focus-within:has(#jump-list:empty) { outline:2px solid var(--blasto-focus) }
#apps .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
@media(min-width:768px) {
  #apps small { display:flex }
}
#apps .app-row { text-decoration:none }
@media(max-width:430px) {
  #apps { position:static; min-width:44px }
  #apps .app-mark { width:44px; height:44px; min-width:44px; min-height:44px }
  #blasto-app-switcher-menu {
    position:absolute; top:calc(100% + 6px); left:8px; right:8px; width:auto;
    max-height:calc(100dvh - var(--blasto-topbar-h) - env(safe-area-inset-top, 0px) - 16px)
  }
}
@media (prefers-reduced-motion: no-preference) {
  #blasto-app-switcher-menu {
    transition:opacity 80ms ease-in, transform 80ms ease-in, display 80ms allow-discrete
  }
  #blasto-app-switcher-menu:not([hidden]) { transition:opacity 120ms cubic-bezier(.2,0,0,1), transform 120ms cubic-bezier(.2,0,0,1) }
  #apps dialog, #apps dialog::backdrop {
    transition:opacity 100ms, transform 100ms, display 100ms allow-discrete, overlay 100ms allow-discrete
  }
  #apps dialog[open] { transition:opacity 140ms, transform 140ms }
  #apps dialog[open]::backdrop { transition:opacity 120ms }
  #blasto-app-switcher-menu[hidden] { opacity:0; transform:translateY(-4px) }
  #apps dialog:not([open]) { opacity:0; transform:scale(.98) }
  #apps dialog:not([open])::backdrop { opacity:0 }
  @starting-style {
    #blasto-app-switcher-menu:not([hidden]) { opacity:0; transform:translateY(-4px) }
    #apps dialog[open] { opacity:0; transform:scale(.98) }
    #apps dialog[open]::backdrop { opacity:0 }
  }
}
@media (prefers-reduced-motion: reduce) {
  #apps .app-mark, #apps .app-mark svg { transition:none }
}
`;

export const appSwitcherScript = String.raw`
const appIds = ${JSON.stringify([...appIcons.keys()])};
const gridIcon = ${JSON.stringify(switcherGridIcon)};
function appIcon(id) {
  return '<img class="blasto-app-icon" src="/app-icons/' + id + '.svg" width="20" height="20" alt="" aria-hidden="true">';
}
const appMark = gridIcon;
const catalogApps = ${JSON.stringify(webApps.map(([id, name]) => ({ id, name, icon_key: id })))};
function siblingUrl(id) {
  const siblings = typeof bootSiblings === "object" && bootSiblings ? bootSiblings : {};
  return siblings[id] || "";
}
function canonicalApps(list) {
  const byId = new Map((Array.isArray(list) ? list : []).filter(safeApp).map(app => [app.id, app]));
  const boot = new Map((Array.isArray(bootApps) ? bootApps : []).filter(safeApp).map(app => [app.id, app]));
  return catalogApps.map(app => {
    const found = byId.get(app.id) ?? boot.get(app.id);
    const web_url = found?.web_url || siblingUrl(app.id) ||
      (app.id === "admin" && globalThis.location?.origin) || "";
    return { ...app, web_url, uri_scheme: found?.uri_scheme ?? null, sso_handoff: !!found?.sso_handoff };
  });
}
// The navigation sheet lists the same apps as plain links, so a phone can open them in a new tab.
function drawSheetApps(apps) {
  const host = $("#sheet-apps");
  if (host) host.innerHTML = apps.map(app => app.id === "admin"
    ? '<button type="button" class="nav-item" aria-current="page">' + appIcon("admin") + esc(app.name) + '</button>'
    : app.web_url
      ? '<a class="nav-item" href="' + esc(app.web_url) + '">' + appIcon(app.icon_key) + esc(app.name) + '</a>'
      : '<span class="nav-item">' + appIcon(app.icon_key) + esc(app.name) + '</span>').join("");
}
function staticMark() {
  return '<button type="button" class="app-mark" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="' +
    t("switcher_aria_label") + '">' + appMark + "</button>";
}
let appKey, appState, appEvents, appRequest, lastAppFetch = 0;

function clearApps() {
  appRequest?.abort();
  appEvents?.abort();
  try { if (appKey) sessionStorage.removeItem(appKey); } catch {}
  appKey = appState = undefined;
  drawApps();
}

function mountApps() {
  // Local authentication has a single owner. Core provides the stable subject.
  const key = "blasto.apps.v1:" + JSON.stringify([
    security.user?.sub ?? null, tenants.map(t => t.id).sort()
  ]);
  if (key !== appKey) {
    clearApps();
    appKey = key;
    refreshApps();
  } else drawApps();
}

async function refreshApps() {
  if (!appKey) return;
  appRequest?.abort();
  appRequest = globalThis.AbortController && new AbortController();
  const signal = appRequest?.signal;
  lastAppFetch = Date.now();
  let state;
  try {
    const response = await fetch("/api/app-switcher", { credentials:"same-origin", signal });
    if (response.status >= 500) throw new Error();
    if (response.ok) state = (await response.json()).switcher;
  } catch {
    if (signal?.aborted) return;
    state = appState;
    try { state ??= JSON.parse(sessionStorage.getItem(appKey)); } catch {}
  }
  if (signal?.aborted) return;
  if ((!Array.isArray(state?.apps) && !Array.isArray(state?.entitled_apps)) || state.current_app !== "admin") state = undefined;
  try {
    if (state) sessionStorage.setItem(appKey, JSON.stringify(state));
    else sessionStorage.removeItem(appKey);
  } catch {}
  if (state && appState && appState.revision === state.revision) return;
  appState = state;
  drawApps();
}

globalThis.addEventListener?.("focus", () => {
  if (Date.now() - lastAppFetch >= 60000) refreshApps();
});

function safeApp(app) {
  if (!app || typeof app.name !== "string" || app.icon_key !== app.id ||
      !appIds.includes(app.id)) return false;
  try {
    const url = new URL(app.web_url);
    return url.origin === app.web_url && (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)));
  } catch { return false; }
}

function drawApps() {
  appEvents?.abort();
  const host = $("#apps");
  if (!host) return;
  const apps = canonicalApps(appState?.apps ?? appState?.entitled_apps ?? bootApps);
  drawSheetApps(apps);
  appEvents = globalThis.AbortController && new AbortController();
  const signal = appEvents?.signal;
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl+K";
  host.innerHTML =
    '<button type="button" class="app-mark" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="' +
    t("switcher_aria_label") + '">' + appMark + "</button>" +
    '<div hidden role="menu" id="blasto-app-switcher-menu" aria-label="' + t("switcher_menu_label") + '">' +
    '<div class="app-heading" aria-hidden="true">' + t("switcher_menu_label") + '</div>' +
    apps.map((app,i) => row(app,i,false)).join("") +
    '<small role="presentation">' + t("switcher_shortcut_hint") + '<kbd>' + shortcut + '</kbd></small></div>' +
    '<dialog role="dialog" aria-modal="true" aria-label="' + t("switcher_shortcut_hint") + '">' +
    '<div class="jump-search"><svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="5"/><path d="M11 11l4 4"/></svg>' +
    '<input autofocus role="combobox" aria-expanded="true" aria-controls="jump-list" aria-autocomplete="list" aria-label="' +
    t("switcher_aria_label") + '" placeholder="' + t("switcher_search_placeholder") + '"><kbd>Esc</kbd></div>' +
    '<div id="jump-list" role="listbox" aria-label="' + t("switcher_menu_label") + '"></div><div role="status" aria-live="polite"></div></dialog>';
  const trigger = host.querySelector?.("button"), menu = $("#blasto-app-switcher-menu");
  const dialog = host.querySelector?.("dialog"), input = dialog?.querySelector?.("input");
  const list = $("#jump-list"), status = dialog?.querySelector?.('[role="status"]');
  const rows = menu?.querySelectorAll?.(".app-row");
  if (!trigger || !menu || !dialog || !input || !rows) return;
  let matches, selected, previousFocus;

  function row(app, i, jump) {
    const current = app.id === "admin";
    const role = jump
      ? 'role="option" id="jump-' + i + '" aria-selected="' + (i === selected) + '"'
      : 'role="menuitemradio" aria-checked="' + current + '"';
    const href = !jump && app.web_url && !current ? ' href="' + esc(app.web_url) + '"' : "";
    const tag = href ? "a" : "button";
    const desc = t("switcher_desc_" + app.id);
    return "<" + tag + (tag === "button" ? ' type="button"' : "") + ' tabindex="-1" class="app-row" data-index="' + i + '" ' +
      role + (current ? ' aria-current="page"' : "") + href + ">" + appIcon(app.icon_key) +
      '<span class="app-copy"><span class="app-name">' + esc(app.name) + '</span><span class="app-desc">' + esc(desc) + "</span></span>" +
      (current ? '<svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8l4 4 8-8"/></svg>' : "") + "</" + tag + ">";
  }
  function closeApps() {
    if (dialog.open) {
      dialog.close();
      if (previousFocus?.isConnected) previousFocus.focus();
      else trigger.focus();
      return;
    }
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    trigger.focus();
  }
  function activate(app, event) {
    closeApps();
    if (!app?.web_url || app.id === "admin") return;
    if (event.ctrlKey || event.metaKey || event.button === 1)
      window.open(app.web_url, "_blank", "noopener,noreferrer");
    else location.assign(app.web_url);
  }
  trigger.onclick = () => {
    if (!menu.hidden) return closeApps();
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    rows[0].focus();
  };
  menu.onkeydown = e => {
    const i = Number(e.target.dataset.index), n = apps.length;
    if (e.key === "Escape" || e.key === "Tab") return closeApps();
    const index = {ArrowDown:(i+1)%n, ArrowUp:(i+n-1)%n, Home:0, End:n-1}[e.key];
    if (Number.isInteger(index)) {
      e.preventDefault();
      rows[index].focus();
    }
  };
  function chooseRow(e) {
    const item = e.target.closest(".app-row");
    if (item && e.button <= 1) {
      e.preventDefault?.();
      activate((dialog.open ? matches : apps)[item.dataset.index], e);
    }
  }
  const listen = signal ? { signal } : undefined;
  host.addEventListener?.("click", chooseRow, listen);
  host.addEventListener?.("auxclick", chooseRow, listen);
  document.addEventListener?.("click", e => {
    if (!menu.hidden && !host.contains?.(e.target)) closeApps();
  }, signal ? { signal, capture: true } : true);
  function selectMatch(i) {
    selected = i;
    list.innerHTML = matches.map((app,j) => row(app,j,true)).join("");
    if (matches.length) {
      input.setAttribute("aria-activedescendant", "jump-" + i);
      list.children[i].scrollIntoView({block:"nearest"});
    } else input.removeAttribute("aria-activedescendant");
  }
  input.oninput = () => {
    const query = input.value.trim().toLowerCase();
    matches = apps.filter(app => app.name.toLowerCase().includes(query) ||
      t("switcher_desc_" + app.id).toLowerCase().includes(query));
    status.className = matches.length ? "sr-only" : "";
    status.textContent = matches.length ? String(matches.length) : t("switcher_no_results");
    selectMatch(0);
  };
  list.onmousedown = e => e.preventDefault();
  dialog.oncancel = e => { e.preventDefault(); closeApps(); };
  dialog.onkeydown = e => {
    const n = matches.length;
    if (e.key === "Tab") { e.preventDefault(); input.focus(); }
    if (!n) return;
    if (e.key === "Enter") {
      e.preventDefault();
      activate(matches[selected], e);
    } else {
      const index = {ArrowDown:(selected+1)%n, ArrowUp:(selected+n-1)%n, Home:0, End:n-1}[e.key];
      if (Number.isInteger(index)) {
        e.preventDefault();
        selectMatch(index);
      }
    }
  };
  document.addEventListener?.("keydown", e => {
    if (modal.open || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
    e.preventDefault();
    if (dialog.open) return input.focus();
    if (!menu.hidden) closeApps();
    previousFocus = document.activeElement;
    input.value = "";
    dialog.showModal();
    input.oninput();
    input.focus();
  }, listen);
}
`;
