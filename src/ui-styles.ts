import { authCardStyles, authErrorStyles } from "./page-shell.ts";

/** Dashboard styles. Colors, type and radii come only from the shared 06 Light and 03 Dark tokens. */
export const dashboardStyles = String.raw`
h1, h2, p { margin: 0; }
h1 { font: 700 var(--blasto-text-page-title)/var(--blasto-leading-tight) var(--blasto-font-display); letter-spacing: -0.025em; }
h2 { font: 600 var(--blasto-text-card-title)/var(--blasto-leading-tight) var(--blasto-font-heading); }
h1:focus { outline: none; }
small, p, .muted { color: var(--muted); }
small { display: block; font-size: var(--blasto-text-xs); }
.row, .brand { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.spread { justify-content: space-between; }
.spread > * { min-width: 0; }
.brand { font: 700 19px/1.2 var(--blasto-font-display); }
.brand svg { width: 34px; height: 34px; flex: none; color: #ad4828; }

/* Page navigation below the top bar, and the menu and account sheets */
.page-nav { display: none; }
.blasto-topbar-account .action-error {
  position: absolute; top: calc(100% + 6px); right: 12px; max-width: min(360px, calc(100vw - 24px)); white-space: normal;
}
.sheet-section + .sheet-section { margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--line); }
.sheet-section .eyebrow { margin: 0 14px 6px; }
.sheet-section .btn { width: 100%; }
#account-sheet .sheet-section .eyebrow { margin-left: 0; }
#theme-help { margin-bottom: 16px; }
#account-sheet .theme-segmented { display: flex; }
.blasto-nav-sheet { overflow-wrap: anywhere; }
@media (min-width: 480px) {
  #account-sheet { right: 0; left: auto; border-radius: var(--blasto-radius-lg) 0 0 var(--blasto-radius-lg); }
}
@media (min-width: 480px) and (prefers-reduced-motion: no-preference) {
  #account-sheet { animation-name: admin-account-in; }
}
@keyframes admin-account-in { from { transform: translateX(100%); } }
/* Phones reach the pages through the menu button instead. */
@media (min-width: 768px) {
  .page-nav {
    position: sticky; top: calc(var(--blasto-topbar-h) + env(safe-area-inset-top, 0px)); z-index: 90;
    display: flex; gap: 2px; padding: 0 12px; overflow-x: auto; scrollbar-width: thin;
    background: var(--blasto-bg); border-bottom: 1px solid var(--line);
  }
  .page-nav button {
    flex: none; min-height: 44px; padding: 0 10px; border: 0; background: transparent; color: var(--muted);
    font: 500 13px/1.2 var(--blasto-font-body); white-space: nowrap; cursor: pointer;
  }
  .page-nav button:hover { background: var(--blasto-surface-hover); color: var(--ink); }
  .page-nav button:focus-visible { outline-offset: -2px; }
  .page-nav [aria-current="page"] {
    color: var(--ink); font-weight: 600; box-shadow: inset 0 -3px 0 var(--blasto-module-accent-text);
  }
}

/* Loading: visible as soon as a page is chosen */
#root[aria-busy="true"] .blasto-topbar::after {
  content: ""; position: absolute; right: 0; bottom: -1px; left: 0; height: 3px;
  background: var(--blasto-gradient-brand); transform-origin: left;
}
#root[aria-busy="true"] main { opacity: 0.6; }
@media (prefers-reduced-motion: no-preference) {
  #root[aria-busy="true"] .blasto-topbar::after { animation: admin-loading 1.2s var(--blasto-ease) infinite; }
  #root main { transition: opacity var(--blasto-dur) var(--blasto-ease); }
}
@keyframes admin-loading { from { transform: scaleX(0); } to { transform: scaleX(1); } }

/* First load: the page is still empty, so it says that it is working and shows no data */
.page-loading p { margin: 0 0 20px; color: var(--muted); }
.loading-block { height: 96px; margin-bottom: 16px; border: 1px solid var(--line); border-radius: var(--blasto-radius-card); background: var(--blasto-surface); }
@media (prefers-reduced-motion: no-preference) {
  .loading-block { animation: admin-waiting 1.4s ease-in-out infinite alternate; }
}
@keyframes admin-waiting { from { opacity: 1; } to { opacity: 0.45; } }

/* Page */
#root { display: flow-root; background: linear-gradient(180deg, var(--blasto-module-soft), transparent 260px); }
main { width: min(1280px, 100% - 32px); margin: 0 auto; padding: 28px 0 calc(40px + env(safe-area-inset-bottom, 0px)); }
.page-head { margin-bottom: 24px; }
.page-head .eyebrow { margin-bottom: 4px; }
.cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 16px; margin: 0 0 24px; }
article, .panel {
  background: var(--blasto-card-gradient); border: 1px solid var(--blasto-card-line);
  border-radius: var(--blasto-radius-card); box-shadow: var(--blasto-shadow-card);
}
article { position: relative; overflow: hidden; padding: var(--blasto-card-pad); }
article::before { content: ""; position: absolute; inset: 0 0 auto; height: 3px; background: var(--blasto-card-accent-gradient); }
article strong { display: block; margin-top: 8px; font: 700 34px/1.2 var(--blasto-font-display); letter-spacing: -0.025em; }
article .icon-badge svg { width: 18px; height: 18px; }
.panel { overflow: hidden; margin: 0 0 24px; }
.pad { padding: var(--blasto-card-pad); }
.pad > .row + *, .pad > h2 + * { margin-top: 8px; }
.empty { padding: 48px 16px; text-align: center; border-top: 1px solid var(--line); }
.section-line { border-top: 1px solid var(--line); }

table { width: 100%; border-collapse: collapse; text-align: left; }
th, td { padding: 12px 16px; border-top: 1px solid var(--line); vertical-align: middle; }
th {
  background: var(--blasto-bg-sunken); color: var(--muted); white-space: nowrap;
  font: 600 var(--blasto-text-eyebrow)/1.4 var(--blasto-font-body);
  letter-spacing: var(--blasto-tracking-eyebrow); text-transform: uppercase;
}
tbody tr:hover { background: var(--blasto-surface-hover); }
td { min-width: 96px; overflow-wrap: break-word; }
td .action-error { min-width: 220px; }
code { font: 500 13px/1.5 var(--blasto-font-mono); overflow-wrap: anywhere; }
pre {
  margin: 8px 0; padding: 14px; white-space: pre-wrap; overflow-wrap: anywhere;
  background: var(--blasto-bg-sunken); border-radius: var(--blasto-radius-md); font: 13px/1.5 var(--blasto-font-mono);
}
summary { min-height: 44px; padding: 10px 0; cursor: pointer; }

/* Billing terms, per-seat prices and the quote calculator */
.prices th { white-space: normal; }
.seat-price {
  display: inline-block; padding: 4px 8px; border-radius: var(--blasto-radius-md);
  background: var(--blasto-module-soft); color: var(--blasto-module-accent-text);
  font-size: var(--blasto-text-sm); font-weight: 700;
}
.pad.split { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; padding-top: 0; }
.split > .box { min-width: 0; padding: 16px; border: 1px solid var(--line); border-radius: var(--blasto-radius-lg); }
.lines { margin: 8px 0 0; }
.lines div { display: flex; justify-content: space-between; gap: 16px; padding: 6px 0; border-top: 1px solid var(--line); }
.lines dd { margin: 0; text-align: right; font-weight: 600; }
.lines .total { color: var(--blasto-module-accent-text); font-weight: 700; }
#calculator > label:first-child { margin-top: 0; }
#calculator [hidden] { display: none; }
.calc-error { color: var(--blasto-danger-text); font-weight: 600; }
@media (max-width: 900px) {
  .pad.split { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 479px) {
  .lines div { flex-direction: column; gap: 4px; }
  .lines dd { text-align: left; }
}

/* Controls */
.link {
  min-height: 44px; padding: 0; border: 0; background: none; color: var(--blasto-accent-text);
  font: 600 14px/1.3 var(--blasto-font-body); text-align: left; cursor: pointer;
}
.link:hover { text-decoration: underline; }
label { display: block; margin: 14px 0; font-weight: 550; font-size: var(--blasto-text-sm); }
input:not([type="checkbox"]), select, textarea {
  display: block; width: 100%; min-height: var(--blasto-control-h); margin-top: 5px; padding: 8px 12px;
  background: var(--blasto-surface); color: var(--ink); border: 1px solid var(--blasto-line-strong);
  font-family: inherit; font-weight: 400;
}
input[type="checkbox"] { width: 20px; height: 20px; margin: 0 6px 0 0; vertical-align: middle; accent-color: var(--accent); }
label:has(> input[type="checkbox"]) { display: flex; align-items: center; min-height: 44px; margin: 4px 0; }
input[type="search"] { width: min(300px, 100%); margin: 0; }
.language { width: auto; }
fieldset { display: flex; flex-wrap: wrap; gap: 0 16px; min-width: 0; margin: 14px 0; border: 1px solid var(--line); border-radius: var(--blasto-radius-input); }
legend { font-weight: 550; font-size: var(--blasto-text-sm); }
form > .form-actions { margin-top: 16px; }
output { display: block; }
output:empty, #estimate:empty { display: none; }
.result { margin-top: 8px; color: var(--blasto-accent-text); }

dialog {
  width: min(480px, calc(100vw - 32px)); max-height: 90vh; max-height: 90dvh; padding: 24px; overflow: auto;
  overscroll-behavior: contain; background: var(--blasto-surface-raised); color: var(--ink);
  border: 1px solid var(--blasto-card-line); border-radius: var(--blasto-radius-lg); box-shadow: var(--blasto-shadow-overlay);
}
dialog::backdrop { background: rgba(20, 19, 24, 0.55); }

@media (min-width: 1024px) and (pointer: fine) {
  td .btn { min-height: 34px; padding: 0 12px; font-size: 13px; }
  .link { min-height: 0; }
}
@media (max-width: 1023px) { .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 639px) {
  main { padding-top: 20px; }
  .cards { gap: 10px; }
  article { padding: 14px; }
  article .icon-badge { display: none; }
  .pad { padding: 16px; }
  .page-head > .action-group, .pad > .action-group { width: 100%; }
  .action-group > .btn-primary:only-child, .action-group > .btn-primary:last-child:nth-child(odd) { grid-column: 1 / -1; }
  input[type="search"] { width: 100%; }
  dialog { padding: 18px; }

  /* Each table row becomes a card of label and value pairs */
  .table-wrap table, .table-wrap tbody, .table-wrap tr { display: block; }
  .table-wrap thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .table-wrap tr { padding: 12px 16px; border-top: 1px solid var(--line); }
  .table-wrap td {
    display: grid; grid-template-columns: minmax(84px, 32%) minmax(0, 1fr); gap: 4px 12px; align-items: center;
    min-width: 0; padding: 5px 0; border: 0; overflow-wrap: anywhere;
  }
  .table-wrap td::before { content: attr(data-label); color: var(--muted); font-size: var(--blasto-text-xs); font-weight: 600; }
  .table-wrap td > .cell { min-width: 0; }
  .table-wrap td:has(.action-group) { grid-template-columns: minmax(0, 1fr); }
  .table-wrap td:empty, .table-wrap td:has(> .cell:empty) { display: none; }
  td .action-error { min-width: 0; }
}

/* Sign-in: the banner reports the error, so the inline copy stays out of view */
${authCardStyles}
${authErrorStyles}
.auth .language { margin: 16px 0 0; }
.auth form output { display: none; }
.cf-turnstile { margin: 12px 0; }
`;
