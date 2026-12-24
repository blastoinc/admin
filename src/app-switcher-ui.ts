import { appIcons } from "./app-icons.ts";

export const appSwitcherStyles = String.raw`
header {
  position:sticky; top:0; z-index:100; height:48px; padding:0 16px 0 12px;
  flex-wrap:nowrap; gap:8px; border-bottom-color:#d9d9cf
}
header nav { flex:1; min-width:0; flex-wrap:nowrap; overflow:auto; scrollbar-width:thin }
header nav button, header > button, header #language { padding:6px 8px }
header > button, header #language { flex:none }
#apps {
  position:relative; min-width:0; max-width:240px; color:var(--ink);
  font-family:Inter,system-ui,-apple-system,sans-serif;
  --ink:#1f1e1d; --muted:#5b5c53; --line:#d9d9cf; --soft:#fff1e6;
  --switcher-hover:color-mix(in srgb, var(--ink) 6%, var(--card));
  --switcher-pressed:color-mix(in srgb, var(--ink) 10%, var(--card));
  --elevation:0 8px 24px rgba(31,30,29,.12), 0 2px 6px rgba(31,30,29,.08);
  --scrim:rgba(31,30,29,.40)
}
.blasto-app-icon { width:20px; height:20px; flex:none; display:block; border-radius:21.875% }
[data-theme="dark"] .blasto-app-icon, .theme-dark .blasto-app-icon {
  box-shadow:0 0 0 1px rgba(169, 167, 157, 0.70)
}
@media (prefers-color-scheme: dark) {
  header { border-bottom-color:#3a3936 }
  #apps {
    --ink:#f7f6f2; --muted:#a9a79d; --line:#3a3936; --soft:#2e2521;
    --elevation:0 8px 24px rgba(0,0,0,.48), 0 2px 6px rgba(0,0,0,.32);
    --scrim:rgba(0,0,0,.56)
  }
  :root:not([data-theme="light"]) .blasto-app-icon { box-shadow:0 0 0 1px rgba(169, 167, 157, 0.70) }
}
#apps svg { flex:none; color:var(--muted) }
#apps .app-mark, .blasto-app-brand {
  display:flex; align-items:center; gap:8px; height:32px; max-width:100%;
  padding:0 6px; border:1px solid transparent; border-radius:9999px;
  font:600 14px/20px Inter,system-ui,-apple-system,sans-serif; color:var(--ink); background:transparent
}
.blasto-app-brand { cursor:default }
#apps span { white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
#apps .app-mark { padding-right:10px; transition:background-color 120ms ease-out }
#apps .app-mark svg { transition:transform 120ms }
#apps .app-mark:hover, #apps .app-row:hover { background:var(--switcher-hover) }
#apps .app-mark:active { background:var(--switcher-pressed) }
#apps .app-mark:focus-visible { outline:2px solid var(--accent); outline-offset:2px }
#apps .app-mark[aria-expanded=true] { background:var(--soft) }
#apps [aria-expanded=true] svg { color:var(--accent); transform:rotate(180deg) }
#blasto-app-switcher-menu, #apps dialog {
  background:var(--card); border:1px solid var(--line); box-shadow:var(--elevation)
}
#blasto-app-switcher-menu {
  position:absolute; top:calc(100% + 6px); left:0; z-index:1000;
  width:240px; min-width:220px; max-width:280px; max-height:calc(100vh - 72px);
  overflow:auto; padding:6px; border-radius:10px
}
.app-heading { padding:6px 10px 4px; color:var(--muted); font-size:11px; font-weight:600; letter-spacing:.06em; text-transform:uppercase }
#apps .app-row {
  display:flex; align-items:center; gap:10px; height:40px; width:100%; padding:0 10px;
  background:transparent; color:var(--ink); border:0; border-radius:6px; font-size:14px; font-weight:500
}
#blasto-app-switcher-menu .app-row + .app-row { margin-top:2px }
#apps .app-row[aria-checked=true] { background:var(--soft); font-weight:600 }
#apps .app-row svg { margin-left:auto; color:var(--accent) }
#apps .app-row:focus-visible, #apps .app-row[aria-selected=true] { outline:2px solid var(--accent); outline-offset:-2px }
#apps .app-row[aria-selected=true] { background:var(--soft) }
#apps small { display:none; align-items:center; justify-content:space-between; margin-top:6px; padding:6px 10px; border-top:1px solid var(--line) }
#apps kbd {
  font:11px ui-monospace,'SFMono-Regular',Consolas,'Liberation Mono',monospace;
  color:var(--muted); border:1px solid var(--muted); border-radius:4px; padding:1px 5px
}
#apps dialog {
  z-index:1101; width:480px; max-width:calc(100vw - 32px); padding:0; border-radius:16px;
  margin:max(48px,12vh) auto 0; max-height:none; overflow:hidden
}
#apps dialog::backdrop { z-index:1100; background:var(--scrim); backdrop-filter:none }
.jump-search { display:flex; align-items:center; height:48px; padding:0 16px; gap:10px; border-bottom:1px solid var(--line) }
#apps input { min-width:0; margin:0; border:0; padding:0; font-size:15px; outline:none }
#apps input::placeholder { color:var(--muted); opacity:1 }
#jump-list { padding:6px; overflow:auto; max-height:calc(100vh - max(48px,12vh) - 66px) }
#jump-list:empty { display:none }
#apps #jump-list .app-row { height:44px; padding:0 12px; gap:12px }
#apps [role=status]:not(.sr-only) { text-align:center; padding:16px; color:var(--muted); font-size:14px }
#apps dialog:focus-within:has(#jump-list:empty) { outline:2px solid var(--accent) }
#apps .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%) }
@media(min-width:768px) {
  header { padding-left:16px }
  #apps small { display:flex }
}
@media(max-width:900px) {
  header { margin-bottom:48px }
  header nav { position:absolute; top:48px; left:0; padding:3px 12px; background:var(--card) }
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
  #apps [aria-expanded=true] svg { transform:none }
}
`;

export const appSwitcherScript = String.raw`
const appIds = ${JSON.stringify([...appIcons.keys()])};
function appIcon(id) {
  return '<img class="blasto-app-icon" src="/app-icons/' + id + '.svg" width="20" height="20" alt="" aria-hidden="true">';
}
const appMark = appIcon("admin") + '<span>Blasto Admin</span>';
const staticMark = '<div class="blasto-app-brand">' + appMark + '</div>';
let appKey, appState, appEvents, appRequest, lastAppFetch = 0;

function clearApps() {
  appRequest?.abort();
  appEvents?.abort();
  try { if (appKey) sessionStorage.removeItem(appKey); } catch {}
  appKey = appState = undefined;
  const host = $("#apps");
  if (host) host.innerHTML = staticMark;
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
  if (!Array.isArray(state?.entitled_apps) || state.current_app !== "admin") state = undefined;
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
  const apps = appState?.entitled_apps.filter(safeApp) ?? [];
  if (apps.length <= 1) {
    host.innerHTML = staticMark;
    return;
  }
  appEvents = new AbortController();
  const { signal } = appEvents;
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘K" : "Ctrl+K";
  host.innerHTML =
    '<button type="button" class="app-mark" aria-haspopup="menu" aria-expanded="false" aria-controls="blasto-app-switcher-menu" aria-label="' +
    t("switcher_aria_label") + '">' + appMark +
    '<svg width="14" height="14" aria-hidden="true"><path d="M2 5l5 5 5-5" stroke="currentColor" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
    '<div hidden role="menu" id="blasto-app-switcher-menu" aria-label="' + t("switcher_menu_label") + '">' +
    '<div class="app-heading" aria-hidden="true">' + t("switcher_menu_label") + '</div>' +
    apps.map((app,i) => row(app,i,false)).join("") +
    '<small role="presentation">' + t("switcher_shortcut_hint") + '<kbd>' + shortcut + '</kbd></small></div>' +
    '<dialog role="dialog" aria-modal="true" aria-label="' + t("switcher_shortcut_hint") + '">' +
    '<div class="jump-search"><svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="5"/><path d="M11 11l4 4"/></svg>' +
    '<input autofocus role="combobox" aria-expanded="true" aria-controls="jump-list" aria-autocomplete="list" aria-label="' +
    t("switcher_aria_label") + '" placeholder="' + t("switcher_search_placeholder") + '"><kbd>Esc</kbd></div>' +
    '<div id="jump-list" role="listbox" aria-label="' + t("switcher_menu_label") + '"></div><div role="status" aria-live="polite"></div></dialog>';
  const trigger = host.querySelector("button"), menu = $("#blasto-app-switcher-menu");
  const dialog = host.querySelector("dialog"), input = dialog.querySelector("input");
  const list = $("#jump-list"), status = dialog.querySelector('[role="status"]');
  const rows = menu.querySelectorAll(".app-row");
  let matches, selected, previousFocus;

  function row(app, i, jump) {
    const current = app.id === "admin";
    const role = jump
      ? 'role="option" id="jump-' + i + '" aria-selected="' + (i === selected) + '"'
      : 'role="menuitemradio" aria-checked="' + current + '"';
    return '<button type="button" tabindex="-1" class="app-row" data-index="' + i + '" ' +
      role + (current ? ' aria-current="page"' : '') + '>' + appIcon(app.icon_key) + esc(app.name) +
      (current ? '<svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8l4 4 8-8"/></svg>' : '') + '</button>';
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
    if (!safeApp(app) || app.id === "admin") return;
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
    if (item && e.button <= 1) activate((dialog.open ? matches : apps)[item.dataset.index], e);
  }
  host.addEventListener("click", chooseRow, {signal});
  host.addEventListener("auxclick", chooseRow, {signal});
  document.addEventListener("click", e => {
    if (!menu.hidden && !host.contains(e.target)) closeApps();
  }, {signal, capture:true});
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
    matches = apps.filter(app => app.name.toLowerCase().includes(query));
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
  document.addEventListener("keydown", e => {
    if (modal.open || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "k") return;
    e.preventDefault();
    if (dialog.open) return input.focus();
    if (!menu.hidden) closeApps();
    previousFocus = document.activeElement;
    input.value = "";
    dialog.showModal();
    input.oninput();
    input.focus();
  }, {signal});
}
`;
