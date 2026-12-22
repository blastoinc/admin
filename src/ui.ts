export const html = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Blasto Admin</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f7f6f2;
  --card: #fffefa;
  --accent: #ad4828;
  --ink: #272420;
  --muted: #706b61;
  --line: #e3dfd6;
  --good: #287154;
  --soft: color-mix(in srgb, var(--accent) 10%, var(--card));
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1f1e1d;
    --card: #282725;
    --accent: #f29a75;
    --ink: #f7f6f2;
    --muted: #bdb6aa;
    --line: #44413d;
    --good: #89d5ac;
  }
}
* {
  box-sizing: border-box;
}
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font:
    14px/1.5 system-ui,
    sans-serif;
}
header,
.row,
nav,
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
header {
  border-bottom: 1px solid var(--line);
  background: var(--card);
  padding: 17px 5%;
  justify-content: space-between;
}
.brand {
  font-weight: 750;
  font-size: 19px;
  letter-spacing: -0.7px;
}
.brand svg {
  width: 34px;
  height: 34px;
  color: #ad4828;
}
nav {
  gap: 3px;
}
nav button {
  background: none;
  border-color: transparent;
  color: var(--muted);
}
nav .selected,
.tag {
  background: var(--soft);
  color: var(--accent);
}
main {
  width: min(1280px, 92%);
  margin: 44px auto;
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: 32px;
  letter-spacing: -1.4px;
}
h2 {
  font-size: 18px;
  letter-spacing: -0.45px;
}
small,
p,
.muted {
  color: var(--muted);
}
small {
  font-size: 12px;
  display: block;
}
button,
input,
select,
textarea {
  font: inherit;
  color: inherit;
  background: var(--card);
  border: 1px solid var(--line);
  padding: 10px 13px;
  border-radius: 8px;
  max-width: 100%;
}
button {
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
}
button:hover {
  border-color: var(--accent);
  color: var(--accent);
}
button:disabled {
  opacity: 0.5;
}
.primary,
.primary:hover {
  color: var(--card);
  background: var(--accent);
  border-color: var(--accent);
}
.spread {
  justify-content: space-between;
}
.cards {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin: 28px 0;
}
article,
dialog,
.panel {
  border: 1px solid var(--line);
  background: var(--card);
  border-radius: 15px;
  box-shadow: 0 2px 4px #31170005;
}
article {
  padding: 21px;
}
article strong {
  font-size: 36px;
  letter-spacing: -1.5px;
  display: block;
  margin-top: 12px;
}
article svg {
  width: 32px;
  height: 32px;
  padding: 6px;
  border-radius: 9px;
  background: var(--soft);
  color: var(--accent);
}
.panel {
  overflow: hidden;
  margin: 20px 0;
}
.pad {
  padding: 20px 23px;
}
.scroll {
  overflow: auto;
}
table {
  width: 100%;
  border-collapse: collapse;
  white-space: nowrap;
  text-align: left;
}
td,
th {
  padding: 16px 20px;
  border-top: 1px solid var(--line);
}
th {
  font-size: 11px;
  letter-spacing: 1px;
  text-transform: uppercase;
  color: var(--muted);
  background: color-mix(in srgb, var(--bg) 65%, var(--card));
}
td button {
  padding: 6px 9px;
  font-size: 12px;
  margin: 2px;
}
.tag {
  font-size: 12px;
  display: inline-block;
  padding: 4px 10px;
  border-radius: 20px;
  font-weight: 600;
  text-transform: capitalize;
}
.active {
  color: var(--good);
  background: color-mix(in srgb, var(--good) 11%, var(--card));
}
.empty {
  text-align: center;
  padding: 56px 10px;
  border-top: 1px solid var(--line);
}
dialog,
.auth {
  width: min(440px, 92vw);
  padding: 28px;
  color: inherit;
}
dialog::backdrop {
  background: #21170d60;
  backdrop-filter: blur(3px);
}
.auth {
  margin: 12vh auto;
}
.auth h1 {
  margin-top: 28px;
}
label {
  display: block;
  margin: 15px 0;
  font-weight: 550;
  font-size: 13px;
}
input:not([type="checkbox"]),
select,
textarea {
  display: block;
  width: 100%;
  margin-top: 5px;
  font-weight: 400;
  font-size: 14px;
}
input[type="search"] {
  width: 255px;
  margin: 0;
}
input[type="checkbox"] {
  accent-color: var(--accent);
}
form button.primary {
  width: 100%;
  margin-top: 10px;
  padding: 12px;
}
pre,
code {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
pre {
  background: var(--bg);
  padding: 14px;
}
output {
  color: var(--accent);
  display: block;
  margin-top: 10px;
}
#toast {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  background: var(--ink);
  color: var(--bg);
  padding: 12px 22px;
  border-radius: 9px;
}
#toast:empty {
  display: none;
}
@media (max-width: 900px) {
  .cards {
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }
  nav {
    order: 3;
    width: 100%;
    flex-wrap: nowrap;
    overflow: auto;
    white-space: nowrap;
  }
  main {
    margin: 24px auto;
  }
  article {
    padding: 13px;
  }
  article svg {
    display: none;
  }
  .pad {
    padding: 15px;
  }
  .row {
    gap: 6px;
  }
  button {
    padding: 9px;
  }
  .cards {
    margin: 18px 0;
  }
}
.link {
  padding: 0;
  margin: 0;
  border: 0;
  font-size: 14px;
}
.link:hover {
  text-decoration: underline;
}
fieldset {
  border: 1px solid var(--line);
  border-radius: 8px;
  margin: 10px 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
fieldset label {
  margin: 4px;
}
summary {
  cursor: pointer;
}
dialog {
  max-height: 90vh;
}
nav button {
  white-space: nowrap;
}
</style></head><body>
<div id="root"></div><dialog id="modal"></dialog><div role="status" id="toast"></div>
<script>
const $ = (s) => document.querySelector(s),
  root = $("#root"),
  modal = $("#modal");
const brand =
  '<div class="brand"><svg viewBox="0 0 36 36"><rect width="36" height="36" rx="10" fill="currentColor"/><path fill="#fffefa" d="M11 7h10a6 6 0 0 1 3 11 6 6 0 0 1-3 11H11l5-9h5a2 2 0 0 0 0-4h-5zm-2 9h5l-5 9z"/></svg>Blasto Admin</div>';
const esc = (x) =>
  String(x ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const names = {
  free_comp: "Free / Comp",
  trial: "Trial",
  pro: "Pro",
  team: "Team",
  enterprise: "Enterprise",
};
const tabs = ["Tenants & Licenses", "Redeem Codes", "Billing & Bundles", "Audit Log", "Settings", "Updates & Recovery"];
let current = 0,
  security,
  licenses = [],
  tenants = [],
  codes = [],
  timer,
  query = "";
function toast(s) {
  $("#toast").textContent = s;
  clearTimeout(timer);
  timer = setTimeout(() => ($("#toast").textContent = ""), 3500);
}
async function api(path, body, method) {
  const r = await fetch("/api/" + path, {
    method: method || (body ? "POST" : "GET"),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok) {
    if (r.status === 401 && security?.authenticated) location.reload();
    throw Error(data.error);
  }
  return data;
}
const admin = (p, b, m) => api("admin/" + p, b, m);
const btn = (label, act, primary = false) =>
  '<button type="button" data-act="' +
  act +
  '" class="' +
  (primary ? "primary" : "") +
  '">' +
  label +
  "</button>";
const field = (label, name, type = "text", attrs = "required") =>
  "<label>" + label + '<input name="' + name + '" type="' + type + '" ' + attrs + "></label>";
const otp = () =>
  field(
    "Authenticator code",
    "code",
    "text",
    'required inputmode="numeric" pattern="[0-9]{6}" autocomplete="one-time-code"',
  );
const form = (body, label) =>
  "<form>" + body + '<output></output><button class="primary">' + label + "</button></form>";
function submit(fn) {
  const f = modal.open ? modal.querySelector("form") : $("form");
  f.onsubmit = async (e) => {
    e.preventDefault();
    const button = f.querySelector(".primary");
    button.disabled = true;
    try {
      await fn(Object.fromEntries(new FormData(f)));
    } catch (error) {
      f.querySelector("output").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };
}
function show(title, body) {
  modal.innerHTML =
    '<div class="row spread"><h2>' + title + "</h2>" + btn("Close", "close") + "</div>" + body;
  modal.showModal();
}
async function start() {
  security = await api("auth/session");
  if (!security.authenticated) {
    const setup = security.setup_required;
    root.innerHTML =
      '<section class="panel auth">' +
      brand +
      "<h1>" +
      (setup ? "Owner Setup" : "Login") +
      "</h1><p>" +
      (setup
        ? "Choose a username and a password of at least 12 characters."
        : "Sign in to manage your licenses.") +
      "</p>" +
      form(
        field("Username", "username") +
          field(
            "Password",
            "password",
            "password",
            'required minlength="12" maxlength="256" placeholder="12–256 characters" autocomplete="' +
              (setup ? "new" : "current") +
              '-password"',
          ) +
          (security.totp_enabled ? otp() : ""),
        setup ? "Create owner account" : "Login",
      ) +
      "</section>";
    submit(async (b) => {
      b.totp = b.code;
      await api("auth/" + (setup ? "setup" : "login"), b);
      await start();
    });
  } else await render();
}
const date = (x) =>
  x
    ? new Date(x).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
    : "Never";
const badge = (x) => '<span class="tag ' + esc(x) + '">' + esc(x) + "</span>";
function table(headers, rows, empty) {
  return rows.length
    ? '<div class="scroll"><table><thead><tr>' +
        headers.map((x) => "<th>" + x + "</th>").join("") +
        "</tr></thead><tbody>" +
        rows.map((r) => "<tr>" + r.map((x) => "<td>" + x + "</td>").join("") + "</tr>").join("") +
        "</tbody></table></div>"
    : '<div class="empty muted">' + empty + "</div>";
}
function rows() {
  const entries = licenses
    .filter((l) => tenants.some((t) => t.id === l.tenant_id))
    .map((l) => [tenants.find((t) => t.id === l.tenant_id), l])
    .concat(tenants.filter((t) => !licenses.some((l) => l.tenant_id === t.id)).map((t) => [t, null]));
  $("#records").innerHTML = table(
    ["Tenant", "Plan", "Status", "Expires", "Actions"],
    entries
      .filter(([t, l]) =>
        [t.name, t.email, t.company, l?.plan, l?.status, l?.id]
          .join(" ")
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
      .map(([t, l]) => {
        const action = (label, a) => btn(label, a + ":" + l.id);
        return [
          '<button class="link" data-act="tenant:' +
            t.id +
            '">' +
            esc(t.name) +
            "</button><small>" +
            esc(t.email) +
            "</small>",
          l ? names[l.plan] : "—",
          badge(l?.status || t.status),
          l ? date(l.expires_at) : "—",
          l
            ? (l.plan === "trial" && ["active", "expired"].includes(l.status)
                ? action("+14d", "14") + action("+30d", "30")
                : "") +
              (l.status === "active" || l.status === "expired"
                ? action("Suspend", "suspended")
                : action("Restore", "active")) +
              (l.status !== "revoked" ? action("Revoke", "revoked") : "") +
              action("Copy Key", "key")
            : "—",
        ];
      }),
    query
      ? "No matching tenants or licenses."
      : "No licenses yet. Grant a free license or start a trial to get started.",
  );
}
async function render() {
  const tab = current;
  let content = "",
    buttons = "";
  if (tab === 0) {
    const [k, t, l] = await Promise.all([admin("overview"), admin("tenants"), admin("licenses")]);
    tenants = t.tenants;
    licenses = l.licenses;
    buttons =
      btn("Generate Redeem Code", "invite") +
      btn("Start Trial", "trial") +
      btn("＋ Grant Free / Comp License", "free_comp", true);
    const stats = [
      [
        "Active Tenants",
        k.active_tenants,
        "M3 21v-3a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v3M10 3a4 4 0 1 0 .01 0M17 4q6 3 0 7M19 14q4 1 3 7",
      ],
      ["Active Trials", k.active_trials, "M12 3a9 9 0 1 0 .01 0M12 7v5l4 2"],
      [
        "Comped / Free Licenses",
        k.comped_licenses,
        "M3 9h18v4H3zM5 13v8h14v-8M12 21V9C0 8 8-3 12 9c4-12 12-1 0 0",
      ],
      ["Expiring Soon", k.expiring_soon, "M4 5h16v16H4zM8 3v4m8-4v4M4 10h16M12 13v2m0 2v1"],
    ];
    content =
      '<div class="cards">' +
      stats
        .map(
          ([label, value, path]) =>
            '<article><div class="row spread muted">' +
            label +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
            path +
            '"/></svg></div><strong>' +
            value +
            "</strong></article>",
        )
        .join("") +
      '</div><section class="panel"><div class="row spread pad"><div class="row"><h2>Tenants &amp; Licenses</h2>' +
      btn("Add tenant", "tenant") +
      '</div><input aria-label="Search tenants and licenses" type="search" placeholder="Search tenants and licenses…" value="' +
      esc(query) +
      '"></div><div id="records"></div><label class="pad"><input id="send-extension" type="checkbox"> Email the new key when extending a trial</label></section>';
  } else if (tab === 1) {
    buttons = btn("＋ Generate Redeem Code", "invite", true);
    codes = (await admin("codes")).codes;
    content = table(
      ["Code", "Plan", "Uses", "Expires", "Status", "Actions"],
      codes.map((c) => [
        "<code>" + esc(c.code) + "</code><small>" + esc(c.notes) + "</small>",
        names[c.plan],
        c.redemptions_count + " / " + c.max_redemptions,
        date(c.expires_at),
        badge(c.available ? "active" : "inactive"),
        btn("Copy", "copy:" + c.id) + btn("Delete", "delete:" + c.id),
      ]),
      "No redeem codes yet.",
    );
  } else if (tab === 2) {
    billing = await admin("billing");
    content = billingPage();
  } else if (tab === 3) {
    content = table(
      ["When", "Event", "Target"],
      (await admin("audit")).audit.map((e) => [
        new Date(e.created_at).toLocaleString(),
        esc(e.action),
        esc(e.id),
      ]),
      "No events.",
    );
  } else if (tab === 5) {
    const [status, updates, history] = await Promise.all([
      api("migrations/status"), api("updates/components"), api("recovery/snapshots"),
    ]);
    const watch = status.watchdog;
    buttons = status.safe_mode
      ? btn("Validate & Resume", "resume", true)
      : btn("Create Snapshot", "snapshot", true);
    content =
      '<div class="pad"><h2>Blasto Admin · Schema v' + status.schema_version + '</h2><p>Watchdog · ' +
      badge(status.safe_mode ? "Safe mode" : "Monitoring") + " · " + watch.threshold +
      " crashes per component in " + watch.window_ms / 60000 + " minutes trigger rollback.</p>" +
      (status.safe_mode ? "<p>Writes paused · " + esc(status.recovery_status) +
        ". Review the snapshot and resolve the cause before resuming.</p>" : "") +
      '</div><h2 class="pad">Component updates</h2>' +
      table(["Component", "Health", "Rollout", "Recent crashes"],
        updates.components.map(c => [esc(c.component), badge(c.health), esc(c.rollout_status), c.crashes]), "No reports.") +
      '<h2 class="pad">Snapshots</h2>' +
      table(["Snapshot", "Created", "Schema", "Restore"],
        history.snapshots.map(s => [esc(s.label) + (s.is_last_known_good ? " · Last known good" : ""),
          new Date(s.created_at).toLocaleString(), s.schema_version, btn("Rollback", "rollback:" + esc(s.id))]), "No snapshots.") +
      '<h2 class="pad">Migration history</h2>' +
      table(["Version", "Migration", "Applied", "Status"],
        status.migrations.map(m => [m.version, esc(m.name), new Date(m.applied_at).toLocaleString(), badge(m.status)]), "No migrations.");
  } else {
    const outbox =
      (await admin("outbox")).outbox
        .map(
          (m) =>
            '<details class="pad"><summary>' +
            esc(m.subject) +
            " · " +
            esc(m.to) +
            " · " +
            date(m.created_at) +
            " · " +
            esc(m.status) +
            "</summary><pre>" +
            esc(m.text) +
            "</pre></details>",
        )
        .join("") || '<div class="empty">No stored emails.</div>';
    content =
      '<div class="pad"><h2>Two-factor authentication</h2><p>Use a six-digit code from your authenticator app at login.</p><br>' +
      btn(security.totp_enabled ? "Disable 2FA" : "Set up 2FA", "totp", true) +
      '</div><h2 class="pad">Email Outbox</h2>' +
      outbox;
  }
  if (tab !== current) return;
  root.innerHTML =
    "<header>" +
    brand +
    "<nav>" +
    tabs
      .map(
        (x, i) =>
          '<button class="' +
          (i === tab ? "selected" : "") +
          '" data-act="tab:' +
          i +
          '">' +
          x +
          "</button>",
      )
      .join("") +
    "</nav>" +
    btn("Log out", "logout") +
    '</header><main><div class="row spread"><div><small>OWNER WORKSPACE</small><h1>' +
    (tab ? tabs[tab] : "Dashboard") +
    '</h1></div><div class="row">' +
    buttons +
    "</div></div>" +
    (tab ? '<section class="panel">' + content + "</section>" : content) +
    "</main>";
  if (!tab) {
    rows();
    $("input[type=search]").oninput = (e) => {
      query = e.target.value;
      rows();
    };
  }
}
function issue(mode) {
  const invite = mode === "invite",
    trial = mode === "trial";
  const title = invite ? "Generate Redeem Code" : trial ? "Start Trial" : "Grant Free / Comp License";
  const fields =
    '<label>Plan<select name="plan">' +
    Object.entries(names)
      .map(
        ([k, v]) =>
          '<option value="' + k + '" ' + (mode === k ? "selected" : "") + ">" + v + "</option>",
      )
      .join("") +
    "</select></label>" +
    field(
      invite ? "Recipient email (for delivery)" : "Tenant email",
      "email",
      "email",
      invite ? "" : "required",
    ) +
    (invite
      ? field("Maximum redemptions", "max_redemptions", "number", 'required min="1" value="1"') +
        field("Notes", "notes", "text", "")
      : field("Name", "name", "text", "") + field("Company", "company", "text", "")) +
    field(
      "License duration in days",
      "duration_days",
      "number",
      'min="1" placeholder="Uses trial policy, otherwise unlimited"',
    ) +
    field(
      invite ? "Code expiry (optional)" : "License expiry (overrides duration)",
      "expires_at",
      "datetime-local",
      "",
    ) +
    '<details><summary>Customize entitlements</summary><label>JSON overrides<textarea name="entitlements" rows="3" placeholder=\'{"max_users": 5}\'></textarea></label></details><label><input type="checkbox" name="send_email"> Send email</label>';
  show(title, form(fields, invite ? "Generate code" : "Issue license"));
  submit(async (b) => {
    for (const k of Object.keys(b)) if (!b[k]) delete b[k];
    for (const k of ["duration_days", "max_redemptions"]) if (b[k]) b[k] = Number(b[k]);
    if (b.expires_at) b.expires_at = new Date(b.expires_at).toISOString();
    if (b.entitlements) b.entitlements = JSON.parse(b.entitlements);
    b.send_email = !!b.send_email;
    const r = await admin(invite ? "codes" : "licenses", b);
    modal.close();
    current = invite ? 1 : 0;
    query = "";
    await render();
    toast(
      (invite ? "Code generated" : "License issued") + (r.delivery ? " · Email: " + r.delivery : ""),
    );
  });
}
let billing;
const money = (n) =>
  n === null
    ? "—"
    : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(n / 100);
const labels = { products: "Product SKUs", bundles: "Bundles", deals: "Deals / Promos" };
function billingPage() {
  const p = billing.policy;
  return (
    '<div class="pad row spread"><div><h2>Pricing in USD</h2><p>Blasto Core powers every product. Annual savings default to ' +
    p.annual_discount_pct +
    '%.</p></div><div class="row">' +
    btn("Billing Policy", "policy") +
    btn("Price Quote", "quote", true) +
    "</div></div>" +
    Object.keys(labels)
      .map((kind) => {
        const deal = kind === "deals";
        return (
          '<div class="pad row spread"><h2>' +
          labels[kind] +
          "</h2>" +
          btn("＋ Add " + kind.slice(0, -1), "edit:" + kind) +
          "</div>" +
          table(
            deal
              ? ["Code", "Offer", "Uses", "Expires", "Status", "Actions"]
              : ["Name", "Includes / SKU", "Monthly", "Annual", "Discount", "Actions"],
            billing[kind].map((x) => {
              const actions =
                btn("Edit", "edit:" + kind + ":" + x.id) + btn("Delete", "remove:" + kind + ":" + x.id);
              return deal
                ? [
                    esc(x.code),
                    esc(x.type.replaceAll("_", " ")) + " " + (x.value || ""),
                    x.redemptions_count + " / " + (x.max_redemptions ?? "∞"),
                    date(x.expires_at),
                    badge(x.active ? "active" : "inactive"),
                    actions,
                  ]
                : [
                    "<b>" + esc(x.name) + "</b><small>" + esc(x.description) + "</small>",
                    esc(x.products?.join(" + ") || x.id),
                    money(x.monthly_cents),
                    money(x.annual_cents),
                    (x.bundle_discount_pct ?? x.effective_annual_discount_pct) +
                      (x.products ? "% bundle" : "% annual"),
                    actions,
                  ];
            }),
            "No " + kind + " yet.",
          )
        );
      })
      .join("")
  );
}
const input = (label, k, v = "", type = "text", extra = "required") =>
  field(label, k, type, extra + ' value="' + esc(v) + '"');
const number = (label, k, v, required = true) =>
  input(label, k, v ?? "", "number", 'min="0" ' + (required ? "required" : ""));
const toggle = (label, k, v) =>
  '<label><input type="checkbox" name="' + k + '" ' + (v ? "checked" : "") + "> " + label + "</label>";
const select = (label, k, opts, v) =>
  "<label>" +
  label +
  '<select name="' +
  k +
  '">' +
  opts
    .map(
      (x) =>
        "<option " +
        (v === x ? "selected" : "") +
        ' value="' +
        esc(x) +
        '">' +
        esc(x.replaceAll("_", " ")) +
        "</option>",
    )
    .join("") +
  "</select></label>";
const choices = (label, k, opts, v = []) =>
  "<fieldset><legend>" +
  label +
  "</legend>" +
  opts
    .map(
      (x) =>
        '<label><input type="checkbox" name="' +
        k +
        '" value="' +
        esc(x) +
        '" ' +
        (v.includes(x) ? "checked" : "") +
        "> " +
        esc(x) +
        "</label>",
    )
    .join("") +
  "</fieldset>";
function billingDialog(act, kind, id) {
  const p = billing.policy,
    o = p.overage_policy,
    r = p.refund_cancellation_policy;
  const skus = billing.products.map((x) => x.id),
    bundles = billing.bundles.map((x) => x.id);
  const x = billing[kind]?.find((item) => item.id === id) || {};
  let fields = "",
    title = "";
  if (act === "policy") {
    title = "Billing Policy";
    fields =
      number("Default trial days", "default_trial_days", p.default_trial_days) +
      number("Annual discount (%)", "annual_discount_pct", p.annual_discount_pct) +
      number(
        "Payment / offline grace days",
        "payment_offline_grace_days",
        p.payment_offline_grace_days,
      ) +
      toggle("Automatic proration", "auto_proration", p.auto_proration) +
      "<p>Overages trigger a soft warning. Work continues.</p>" +
      number("Extra seat (cents)", "per_seat_cents", o.per_seat_cents) +
      number("Extra worker (cents)", "per_worker_cents", o.per_worker_cents) +
      toggle("Cancel at period end", "cancel_at_period_end", r.cancel_at_period_end) +
      number("New annual refund window (days)", "new_annual_refund_days", r.new_annual_refund_days);
  } else if (act === "quote") {
    title = "Price Quote";
    fields =
      select("Bundle or custom selection", "bundle_id", ["", ...bundles]) +
      choices("Individual products", "products", skus) +
      select("Billing interval", "interval", ["monthly", "annual"]) +
      input("Promo code", "deal_code", "", "text", "") +
      "<details><summary>Proration preview</summary>" +
      number("Current price (cents)", "current_cents", null, false) +
      number("Period days", "period_days", 30) +
      number("Days left", "remaining_days", 15) +
      '</details><div id="estimate"></div>';
  } else {
    title = (id ? "Edit " : "Add ") + kind.slice(0, -1);
    if (kind !== "deals")
      fields = (id ? "" : input("ID (lowercase)", "id")) + input("Name", "name", x.name);
    if (kind === "products")
      fields +=
        input("Description", "description", x.description, "text", "") +
        number("Monthly price (cents)", "monthly_cents", x.monthly_cents) +
        number(
          "Annual discount (%, blank inherits policy)",
          "annual_discount_pct",
          x.annual_discount_pct,
          false,
        );
    if (kind === "bundles")
      fields +=
        choices("Included products", "products", [...skus, "core"], x.products) +
        number("Bundle discount (%)", "bundle_discount_pct", x.bundle_discount_pct);
    if (kind === "deals")
      fields =
        input("Code", "code", x.code) +
        select(
          "Type",
          "type",
          ["percent_off", "fixed_amount_off", "free_months", "trial_extension", "lifetime_free_comp"],
          x.type,
        ) +
        number("Value (%, cents, months or days)", "value", x.value, false) +
        number("Limit (blank for unlimited)", "max_redemptions", x.max_redemptions, false) +
        number("Redemptions used", "redemptions_count", x.redemptions_count ?? 0) +
        input("Expiration (ISO date or blank)", "expires_at", x.expires_at || "", "text", "") +
        toggle("Active", "active", x.active ?? true) +
        toggle("Public", "public", x.public ?? true) +
        "<p>Leave both lists empty to include everything.</p>" +
        choices("Products", "applicable_skus", skus, x.applicable_skus) +
        choices("Bundles", "applicable_bundles", bundles, x.applicable_bundles);
  }
  show(title, form(fields, act === "quote" ? "Calculate" : "Save"));
  submit(async (b) => {
    const f = modal.querySelector("form"),
      data = new FormData(f);
    for (const el of f.elements) {
      if (el.type === "number") b[el.name] = el.value === "" ? null : Number(el.value);
      if (el.type === "checkbox")
        b[el.name] = el.closest("fieldset") ? data.getAll(el.name) : el.checked;
    }
    if (act === "quote") {
      modal.querySelector("output").textContent = "";
      const result = $("#estimate");
      result.innerHTML = "";
      if (b.bundle_id) delete b.products;
      if (b.current_cents !== null)
        b.proration = {
          current_cents: b.current_cents,
          remaining_days: b.remaining_days,
          period_days: b.period_days,
        };
      const q = await admin("billing/quote", b);
      result.innerHTML =
        "<pre>Subtotal  " +
        money(q.subtotal_cents) +
        "\nSavings   " +
        money(q.discount_cents) +
        "\nTotal     " +
        money(q.total_cents) +
        "\nTrial     " +
        q.trial_days +
        " days\nProration " +
        money(q.proration_cents) +
        "</pre>";
      return;
    }
    if (act === "policy") {
      const { per_seat_cents, per_worker_cents, cancel_at_period_end, new_annual_refund_days, ...base } =
        b;
      await admin(
        "billing/policy",
        {
          ...base,
          overage_policy: { per_seat_cents, per_worker_cents },
          refund_cancellation_policy: { cancel_at_period_end, new_annual_refund_days },
        },
        "PUT",
      );
    } else await admin("billing/" + kind + (id ? "/" + id : ""), b, id ? "PATCH" : "POST");
    modal.close();
    await render();
  });
}

document.onclick = async (e) => {
  const a = e.target.closest("[data-act]")?.dataset.act;
  if (!a) return;
  const [act, id, item] = a.split(":");
  try {
    if (["snapshot", "rollback", "resume"].includes(act)) {
      if (act === "rollback") {
        if (!confirm("Replace tenants, licenses, billing, codes and audit history with this snapshot? Later changes will be lost.")) return;
        await api("recovery/rollback", { snapshot_id: id });
      } else if (act === "resume") {
        await api("migrations/run", {});
      } else await api("recovery/snapshots", {});
      await render();
      return toast({snapshot:"Snapshot created", rollback:"Snapshot restored", resume:"Writes resumed"}[act]);
    }
    if (act === "close") {
      modal.close();
      modal.replaceChildren();
      return;
    }
    if (act === "tenant") {
      const t = tenants.find((x) => x.id === id) || {};
      const urls = ["core", "vibe", "bots", "pulse"];
      show(
        id ? "Edit tenant" : "Add tenant",
        form(
          input("Name", "name", t.name) +
            input("Email", "email", t.email, "email") +
            input("Company", "company", t.company, "text", "") +
            select("Status", "status", ["active", "comped", "trial", "suspended", "revoked"], t.status) +
            '<label>Notes<textarea name="notes">' +
            esc(t.notes) +
            "</textarea></label><details><summary>Instance URLs</summary>" +
            urls
              .map((k) =>
                input("Blasto " + k[0].toUpperCase() + k.slice(1), k, t.instance_urls?.[k], "url", ""),
              )
              .join("") +
            "</details>",
          "Save tenant",
        ) + (id ? btn("Delete tenant", "drop:" + id) : ""),
      );
      return submit(async (b) => {
        b.instance_urls = {};
        for (const k of urls) {
          if (b[k]) b.instance_urls[k] = b[k];
          delete b[k];
        }
        await admin("tenants" + (id ? "/" + id : ""), b, id ? "PATCH" : "POST");
        modal.close();
        await render();
      });
    }
    if (act === "drop") {
      if (!confirm("Delete this tenant and all of their licenses?")) return;
      await admin("tenants/" + id, undefined, "DELETE");
      modal.close();
      return await render();
    }
    if (act === "logout") {
      await api("auth/logout", {});
      return location.reload();
    }
    if (["edit", "policy", "quote"].includes(act)) return billingDialog(act, id, item);
    if (act === "remove") {
      if (!confirm("Delete this item?")) return;
      await admin("billing/" + id + "/" + item, undefined, "DELETE");
      return await render();
    }
    if (act === "tab") current = Number(id);
    else if (["trial", "free_comp", "invite"].includes(act)) return issue(act);
    else if (act === "totp") {
      const enable = !security.totp_enabled;
      const setup = enable ? await api("auth/totp/setup", {}) : null;
      show(
        enable ? "Set up 2FA" : "Disable 2FA",
        form(
          (setup
            ? "<p>Enter this secret in your authenticator app.</p><pre>" + esc(setup.secret) + "</pre>"
            : "") + otp(),
          enable ? "Enable 2FA" : "Disable 2FA",
        ),
      );
      return submit(async (b) => {
        await api("auth/totp/" + (enable ? "enable" : "disable"), b);
        modal.close();
        await start();
      });
    } else if (act === "copy" || act === "key") {
      await navigator.clipboard.writeText(
        act === "key"
          ? licenses.find((l) => l.id === id).license_key
          : codes.find((c) => c.id === id).code,
      );
      return toast("Copied");
    } else if (act === "delete") {
      if (!confirm("Delete this code?")) return;
      await admin("codes/" + id, undefined, "DELETE");
    } else if (act === "14" || act === "30") {
      const r = await admin("licenses/" + id + "/extend", {
        days: Number(act),
        send_email: $("#send-extension").checked,
      });
      toast(r.delivery ? "Extended · Email " + r.delivery : "Extended · Copy the updated key");
    } else {
      if (act === "revoked" && !confirm("Revoke this license?")) return;
      await admin("licenses/" + id + "/status", { status: act });
    }
    await render();
  } catch (error) {
    toast(error.message);
  }
};
start().catch((error) => toast(error.message));
</script></body></html>`;
