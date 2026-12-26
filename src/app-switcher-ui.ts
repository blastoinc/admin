// The dashboard side of the app switcher. The shared Blasto UI draws the menu and the mobile list.
// This file picks the list to show, keeps it fresh and adds quick jump (Cmd/Ctrl+K).

export const appSwitcherStyles = String.raw`
#jump {
  width:480px; max-width:calc(100vw - 32px); padding:0; border-radius:var(--blasto-radius-lg);
  border-color:var(--blasto-line-strong); margin:max(48px,12vh) auto 0; max-height:none; overflow:hidden
}
.jump-search { display:flex; align-items:center; height:52px; padding:0 16px; gap:10px; border-bottom:1px solid var(--line) }
.jump-search svg { flex:none; color:var(--muted) }
.jump-search kbd {
  flex:none; white-space:nowrap; font:11px var(--blasto-font-mono);
  color:var(--muted); border:1px solid var(--muted); border-radius:4px; padding:1px 5px
}
#jump input { min-width:0; min-height:44px; margin:0; border:0; padding:0; background:transparent; font-size:16px; outline:none }
#jump input::placeholder { color:var(--muted); opacity:1 }
#jump-list { padding:6px; overflow:auto; max-height:calc(100vh - max(48px,12vh) - 70px) }
#jump-list:empty { display:none }
#jump-list .blasto-app-item { background:transparent; border:0 }
#jump-list .blasto-app-item[aria-selected=true] { background:var(--blasto-module-soft); outline:2px solid var(--blasto-focus); outline-offset:-2px }
#jump [role=status]:not(.blasto-sr-only) { text-align:center; padding:16px; color:var(--muted); font-size:14px }
#jump:focus-within:has(#jump-list:empty) { outline:2px solid var(--blasto-focus) }
@media (prefers-reduced-motion: no-preference) {
  #jump, #jump::backdrop { transition:opacity 100ms, transform 100ms, display 100ms allow-discrete, overlay 100ms allow-discrete }
  #jump:not([open]) { opacity:0; transform:scale(.98) }
  #jump:not([open])::backdrop { opacity:0 }
  @starting-style {
    #jump[open] { opacity:0; transform:scale(.98) }
    #jump[open]::backdrop { opacity:0 }
  }
}
`;

export const appSwitcherScript = String.raw`
let appKey, appState, appRequest, appMenu, lastAppFetch = 0;

function safeApp(app) {
  if (!app || typeof app.name !== "string" || app.icon_key !== app.id) return false;
  try {
    const url = new URL(app.web_url);
    return url.origin === app.web_url && (url.protocol === "https:" ||
      (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)));
  } catch { return false; }
}
/**
 * Always the full list, also when signed out or when the request fails or is empty. The server embeds it as
 * bootApps after blasto/switcher.blasto picked the environment and the addresses, so no routing default lives here.
 * Addresses from the last successful request replace the embedded ones.
 */
function switcherList() {
  const fetched = [appState?.apps, appState?.entitled_apps].find(Array.isArray) ?? [];
  const known = new Map(fetched.filter(safeApp).map(app => [app.id, app]));
  return BlastoUI.sortSwitcherApps(bootApps.map(app => known.get(app.id) ?? app), { lang });
}
function drawApps() {
  appMenu?.destroy();
  appMenu = BlastoUI.initAppSwitcher({ apps: switcherList(), iconBase: "/app-icons/" });
}

function clearApps() {
  appRequest?.abort();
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

/** Quick jump: search the same apps by name or description. The browser returns the focus on close. */
function openJump() {
  const dialog = $("#jump");
  if (dialog.open) return;
  appMenu?.close();
  const apps = switcherList();
  let matches, selected;
  dialog.setAttribute("aria-label", t("switcher_shortcut_hint"));
  dialog.innerHTML =
    '<div class="jump-search"><svg aria-hidden="true" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="5"/><path d="M11 11l4 4"/></svg>' +
    '<input autofocus role="combobox" aria-expanded="true" aria-controls="jump-list" aria-autocomplete="list" aria-label="' +
    t("switcher_aria_label") + '" placeholder="' + t("switcher_search_placeholder") + '"><kbd>Esc</kbd></div>' +
    '<div id="jump-list" role="listbox" aria-label="' + t("switcher_menu_label") + '"></div><div role="status" aria-live="polite"></div>';
  const input = dialog.querySelector("input"), list = dialog.querySelector("#jump-list");
  const status = dialog.querySelector('[role="status"]');
  const row = (app, i) =>
    '<button type="button" tabindex="-1" class="blasto-app-item" role="option" id="jump-' + i + '" data-index="' + i +
    '" aria-selected="' + (i === selected) + '"' + (app.id === "admin" ? ' aria-current="page"' : "") +
    '><img class="blasto-app-item-icon" src="/app-icons/' + app.id + '.svg" alt="" width="24" height="24">' +
    '<span class="blasto-app-item-copy"><span class="blasto-app-item-name">' + esc(app.name) +
    '</span><span class="blasto-app-item-desc">' + esc(app.description) + "</span></span></button>";
  function select(i) {
    selected = i;
    list.innerHTML = matches.map(row).join("");
    if (matches.length) {
      input.setAttribute("aria-activedescendant", "jump-" + i);
      list.children[i].scrollIntoView({ block:"nearest" });
    } else input.removeAttribute("aria-activedescendant");
  }
  function choose(app, event) {
    dialog.close();
    if (!app || app.id === "admin") return;
    if (event.ctrlKey || event.metaKey || event.button === 1)
      window.open(app.web_url, "_blank", "noopener,noreferrer");
    else location.assign(app.web_url);
  }
  input.oninput = () => {
    const query = input.value.trim().toLowerCase();
    matches = apps.filter(app => (app.name + "\n" + app.description).toLowerCase().includes(query));
    status.className = matches.length ? "blasto-sr-only" : "";
    status.textContent = matches.length ? String(matches.length) : t("switcher_no_results");
    select(0);
  };
  list.onmousedown = event => event.preventDefault();
  list.onclick = list.onauxclick = event => {
    const item = event.target.closest(".blasto-app-item");
    if (item && event.button <= 1) choose(matches[item.dataset.index], event);
  };
  dialog.onkeydown = event => {
    const n = matches.length;
    if (event.key === "Tab") return event.preventDefault();
    if (!n) return;
    const index = { ArrowDown:(selected+1)%n, ArrowUp:(selected+n-1)%n, Home:0, End:n-1 }[event.key];
    if (event.key !== "Enter" && index === undefined) return;
    event.preventDefault();
    if (event.key === "Enter") choose(matches[selected], event);
    else select(index);
  };
  input.oninput();
  dialog.showModal();
}
document.addEventListener?.("keydown", event => {
  if (modal.open || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k") return;
  event.preventDefault();
  openJump();
});
`;
