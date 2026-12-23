import { bucketOptions } from "./datetime.ts";
import { trustOptions } from "./trust.ts";

export const trustStyles = String.raw`
#trust .controls { display: flex; align-items: end; gap: 10px; flex-wrap: wrap; }
#trust .controls label { flex: 1 1 130px; margin: 0; }
#trust .controls button { width: auto; margin: 0; padding: 10px 13px; }
#trust .controls input { min-width: 0; }
#trust .controls output:not(:empty) { flex-basis: 100%; }
#trust .controls output:empty, #trust [hidden], dialog label[hidden] { display: none; }
#trust nav { border-block: 1px solid var(--line); padding: 8px 16px; background: var(--bg); }
#trust td { vertical-align: top; }
#trust td details { max-width: min(420px, 74vw); white-space: normal; }
#trust td small { white-space: normal; overflow-wrap: anywhere; max-width: 280px; }
#trust .stop { background: var(--soft); }
#trust .stop h2 { color: var(--accent); }
#trust .row label { margin: 0; }
#trust .tag { text-transform: none; }
#trust .empty { padding: 28px 10px; }
.metrics label { flex: 1 1 130px; min-width: 0; }
#trust .controls > .row, #trust .metrics, #decision { flex-basis: 100%; min-width: 0; }
#decision:empty { display: none; }
`;

// Runs inside the existing dashboard script, sharing its forms, locale and escaping.
export const trustScript = String.raw`
const options = ${JSON.stringify(trustOptions)};
const buckets = ${JSON.stringify(bucketOptions)};
let trustGeneration = 0, trustRead = 0, trustTimer, trustFlags, trustUser = "", section = "";
let filters = {}, policies = [], rules = [], stops = [];
const leases = new Map();
const tr = key => t("trust." + key);
const trustLabel = key => esc(Object.hasOwn(catalogs.en, "trust." + key) ? tr(key) : t(key));
const amount = n => new Intl.NumberFormat(locale, { maximumFractionDigits: 6 }).format(n);
const percent = n => new Intl.NumberFormat(locale, { style: "percent" }).format(n / 100);
const tag = (key, good = false) => '<span class="tag' + (good ? " active" : "") + '">' + trustLabel(key) + '</span>';
const trustBtn = (key, action, id, primary) =>
  btn(trustLabel(key), "trust:" + action + (id == null ? "" : ":" + encodeURIComponent(id)), primary);
const trustTable = (columns, rows) => table(columns.split(" ").map(trustLabel), rows, tr("empty"));
const heading = (key, buttons = "") => '<div class="row spread pad"><h2>' + trustLabel(key) +
  '</h2><div class="row">' + buttons + '</div></div>';
const note = text => '<p class="pad">' + esc(text) + '</p>';
const detail = (key, content) => '<details><summary>' + trustLabel(key) + '</summary>' + content + '</details>';
const optional = (key, value = "", type = "text", extra = "") => input(trustLabel(key), key, value, type, extra);
const required = (key, value = "") => input(trustLabel(key), key, value);
const reasonField = required => field(tr("reason"), "reason", "text", 'maxlength="1000"' + (required ? " required" : ""));
function menu(key, values, value, blank) {
  return '<label>' + trustLabel(key) + '<select name="' + key + '">' +
    (blank ? '<option value="">' + trustLabel(blank) + '</option>' : "") +
    values.map(v => '<option value="' + esc(v) + '"' + (v === value ? " selected" : "") + '>' +
      (key === "principal" ? esc(v) : trustLabel(v)) + '</option>').join("") + '</select></label>';
}
function controls(kind, fields, submitKey, extra = "") {
  return '<form class="controls" data-trust="' + kind + '">' + fields +
    '<button class="primary">' + trustLabel(submitKey) + '</button>' + extra + '<output></output></form>';
}
function trustApi(path, body, method, csv) {
  const headers = trustUser ? { "X-Blasto-User-Id": trustUser } : {};
  return api("admin/trust/" + path, body, method, headers, csv);
}
function displayJson(value) {
  const text = JSON.stringify(value, (key, v) => {
    if (typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(v)) return date(v);
    if (typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v)) return bucket(v, "daily");
    if (key === "expires_at" && typeof v === "number") return date(v * 1000);
    return v;
  }, 2);
  return "<pre>" + esc(text) + "</pre>";
}
function bucket(value, period) {
  const day = value.length === 7 ? value + "-01" : value;
  const d = new Date(day + "T00:00:00Z");
  return Number.isFinite(d.getTime()) ? new Intl.DateTimeFormat(locale, buckets[period]).format(d) : "";
}
function filterForm() {
  const f = filters[section] || {};
  const risk = trustFlags.risk_tiers ? menu("risk_tier", options.risks, f.risk_tier, "any") : "";
  const fields = keys => keys.split(" ").map(key => optional(key, f[key])).join("");
  if (section === "approvals")
    return controls("filter", menu("status", options.statuses, f.status, "any") + fields("bot user") + risk, "filter");
  if (section === "hard_caps") return controls("filter", fields("bot_id"), "showUsage");
  if (section === "audit")
    return controls("filter", fields("q actor bot tenant action") + risk +
      menu("surface", options.surfaces, f.surface, "any") +
      ["from", "to"].map(k => optional(k, localInput(f[k]), "datetime-local", 'step="any"')).join("") +
      optional("rowLimit", f.limit ?? 100, "number", 'min="1" max="1000"'), "filter",
      '<button value="json">' + tr("json") + '</button><button value="csv">' + tr("csv") + '</button>');
  return "";
}

async function trustPage(generation) {
  let data;
  trustFlags = null;
  try {
    data = await api("admin/trust/capabilities");
  } catch (error) {
    return note(errorText(error)) + '<div class="pad">' + trustBtn("refresh", "reload") + '</div>';
  }
  if (generation !== trustGeneration) return "";
  const flags = data.trust_guardrails;
  if (flags?.api_version !== "v1" || flags.base !== "/api/trust")
    return note(tr("unavailable")) + '<div class="pad">' + trustBtn("refresh", "reload") + '</div>';
  trustFlags = flags;
  const users = data.user_ids || [];
  if (trustUser && !users.includes(trustUser)) {
    trustFlags = null;
    return note(tr("error.forbidden")) + '<div class="pad">' + trustBtn("defaultUser", "default") + '</div>';
  }
  const panels = ["approvals", "hard_caps", "audit", "scoped_leases", "circuit_breakers", "dry_run"]
    .filter(key => flags[key] || (key === "scoped_leases" && flags.secret_redaction));
  if (!panels.includes(section)) section = panels[0] || "";
  const menuBar = panels.map(key => '<button class="' + (section === key ? "selected" : "") +
    '" data-act="trust:section:' + key + '">' + trustLabel(key) + '</button>').join("");
  const fields = filterForm();
  return '<div id="trust"><div class="row spread pad"><p>' + tr("visibility") + '</p><div class="row">' +
    (users.length ? menu("principal", users, trustUser, "defaultUser") : "") +
    trustBtn("refresh", "reload") + '</div></div>' +
    (flags.kill_switch ? '<div class="stop pad"><h2>' + tr("kill_switch") + '</h2><p>' + tr("stopHelp") + '</p>' +
      controls("pause", menu("scope", options.stopScopes) + optional("scope_id") + reasonField(false), "pause") +
      '</div><div id="trust-stops" aria-live="polite"></div>' : "") +
    (panels.length ? '<nav>' + menuBar + '</nav>' : flags.kill_switch ? "" : note(tr("unavailable"))) +
    (fields ? '<div class="pad">' + fields + '</div>' : "") +
    '<div id="trust-results"></div></div>';
}

function targetField(select, name, active) {
  const el = select.form.elements.namedItem(name);
  el.disabled = !active;
  el.required = active;
  el.closest("label").hidden = !active;
}
function choosePrincipal(value) {
  // Remove the previous principal's controls before any asynchronous discovery.
  $("#trust").innerHTML = "";
  $("#toast").textContent = "";
  trustUser = value;
  filters = {};
  policies = [];
  rules = [];
  stops = [];
  leases.clear();
  return render();
}
function trustChange(el) {
  if (el.name === "principal") return choosePrincipal(el.value);
  if (el.name === "scope" && el.form?.dataset.trust === "pause")
    targetField(el, "scope_id", options.targeted.includes(el.value));
}

function scopeText(row) {
  return trustLabel(row.scope) + (row.scope_id || row.bot_id ? " · " + esc(row.scope_id || row.bot_id) : "");
}
function contextSummary(row) {
  return ["task_id", "store_id", "org_id"].filter(k => row[k])
    .map(k => "<small>" + trustLabel(k) + " · " + esc(row[k]) + "</small>").join("");
}
function stopRows(data) {
  stops = data.stops;
  return (data.paused ? heading("paused") : note(tr("running"))) +
    (stops.length ? trustTable("scope when actor reason actions", stops.map(s => [
      scopeText(s), s.at ? date(s.at) : "", esc(s.actor), esc(s.reason),
      trustBtn("resume", "resume", s.id),
    ])) : "");
}
function approvals(data) {
  return trustTable("when action risk_tier user bot surface status actions", data.approvals.map(a => [
    date(a.created_at), esc(a.action) + contextSummary(a) + detail("preview", "<small>" + esc(a.id) + "</small>" +
      displayJson(a.preview)), tag(a.risk_tier, a.risk_tier === "read"),
    esc(a.user), esc(a.bot_id), trustLabel(a.surface), trustLabel(a.status) +
      (a.decided_at ? "<small>" + date(a.decided_at) + " · " + esc(a.actor) + "</small>" : "") +
      (a.reason ? "<small>" + esc(a.reason) + "</small>" : ""),
    a.status === "pending" ? trustBtn("approve", "approve", a.id, true) + trustBtn("deny", "deny", a.id) : "",
  ]));
}
function auditRows(data) {
  return trustTable("when actor tenant bot surface action risk_tier decision actions", data.entries.map(e => [
    date(e.at), esc(e.actor), esc(e.tenant), esc(e.bot_id), trustLabel(e.surface),
    esc(e.action) + detail("details", "<small>" + esc(e.id) + "</small>" + contextSummary(e) +
      tr("inputs") + displayJson(e.inputs) + tr("outputs") + displayJson(e.outputs)),
    tag(e.risk_tier, e.risk_tier === "read"), trustLabel(e.decision),
    trustFlags.undo && e.risk_tier === "write_reversible" && e.undo && typeof e.undo === "object" &&
      !Array.isArray(e.undo) && Object.keys(e.undo).length ? trustBtn("undo", "undo", e.id) : "",
  ]));
}
function headroomRows(data) {
  return trustTable("scope period metric consumedAmount maximum remaining status", data.headroom.map(h => {
    const alerts = (data.alerts || []).filter(a =>
      ["scope", "bot_id", "period", "date", "metric"].every(k => a[k] === h[k]));
    const frozen = h.limit !== null && (h.remaining === 0 || h.used >= h.limit);
    return [scopeText(h), trustLabel(h.period) + "<small>" + bucket(h.date, h.period) + "</small>",
      trustLabel(h.metric), amount(h.used), h.limit === null ? tr("unlimited") : amount(h.limit),
      h.remaining === null ? tr("unlimited") : amount(h.remaining),
      frozen ? tag("frozen") + " " + percent(100) :
        alerts.map(a => '<span class="tag">' + tr("alert") + " " + percent(a.threshold) + '</span>').join(" ")];
  }));
}
function capsPage(caps, usage) {
  policies = caps.policies;
  const limits = values => options.metrics.filter(k => values[k] != null)
    .map(k => trustLabel(k) + " · " + amount(values[k])).join("<br>") || tr("unlimited");
  return heading("usage", usage.frozen ? tag("frozen") : "") + headroomRows(usage) +
    heading("hard_caps", trustBtn("setCaps", "caps", null, true)) +
    trustTable("scope daily monthly actions", policies.map(p => [
      scopeText(p), limits(p.daily), limits(p.monthly), trustBtn("edit", "caps", p.id),
    ]));
}
function leaseRows() {
  return note(tr(trustFlags.secret_redaction ? "redaction" : "noRedaction")) +
    (trustFlags.scoped_leases ? heading("leases", trustBtn("revokeId", "revoke") +
      trustBtn("verify", "verify") + trustBtn("issueLease", "issue", null, true)) +
      note(tr("leaseHelp")) + trustTable("leaseId user bot_id scopes expires status actions",
        [...leases.values()].map(l => {
          const status = l.revoked ? "revoked" : l.expires_at * 1000 <= Date.now() ? "expired" : "lastValid";
          return [esc(l.id), esc(l.user), esc(l.bot_id) + contextSummary(l), esc(l.scopes.join(", ")),
            date(l.expires_at * 1000), trustLabel(status), status === "lastValid" ? trustBtn("revoke", "revoke", l.id) : ""];
        })) : "");
}
function breakerRows(data) {
  rules = data.rules;
  const alerts = new Map(data.alerts.map(a => [a.id, a]));
  return heading("circuit_breakers", trustBtn("setRule", "rule", null, true)) + note(tr("breakerHelp")) +
    trustTable("bot service signal threshold window_seconds status actions", rules.map(r => [
      esc(r.bot_id), esc(r.service), trustLabel(r.signal), amount(r.threshold), amount(r.window_seconds),
      tag(r.open ? "open" : "monitoring", !r.open),
      trustBtn("edit", "rule", r.id) + (r.open ? trustBtn("reset", "reset", r.id) : ""),
    ])) + heading("alerts") + trustTable("when bot service signal source", [...alerts.values()].map(a => [
      date(a.at), esc(a.bot_id), esc(a.service), trustLabel(a.signal), trustLabel(a.source),
    ]));
}

function queryPath(path, params) {
  const query = new URLSearchParams(params).toString();
  return query ? path + "?" + query : path;
}
async function refreshTrust(poll = false) {
  if (trustTimer) clearTimeout(trustTimer);
  const generation = trustGeneration, read = ++trustRead;
  const active = () => generation === trustGeneration && read === trustRead && current === 8;
  async function update(selector, request, view) {
    const el = $(selector);
    let html;
    try {
      const data = await request;
      if (!active()) return;
      html = view(data);
    } catch (error) {
      html = note(errorText(error));
    }
    if (active() && html !== el.lastView) {
      el.innerHTML = html;
      el.lastView = html;
    }
  }
  const tasks = [];
  if (trustFlags.kill_switch) {
    const scope = $('#trust select[name="scope"]');
    if (scope) trustChange(scope);
    tasks.push(update("#trust-stops", trustApi("kill-switch"), stopRows));
  }
  const params = filters[section] || {};
  const panel = (request, view) => tasks.push(update("#trust-results", request, view));
  if (section === "approvals") panel(trustApi(queryPath("approvals", params)), approvals);
  if (section === "hard_caps")
    panel(Promise.all([trustApi("caps"), trustApi(queryPath("usage", params))]), ([c, u]) => capsPage(c, u));
  if (section === "audit" && !poll) panel(trustApi(queryPath("audit", params)), auditRows);
  if (section === "scoped_leases") panel(null, leaseRows);
  if (section === "circuit_breakers") panel(trustApi("breakers"), breakerRows);
  if (section === "dry_run" && !poll) panel(null, dryForm);
  await Promise.all(tasks);
  if (active() && (trustFlags.kill_switch || ["approvals", "hard_caps", "scoped_leases", "circuit_breakers"].includes(section)))
    trustTimer = setTimeout(() => refreshTrust(true), 15000);
}

function metricFields(prefix) {
  return '<fieldset class="metrics"><legend>' + trustLabel(prefix) + '</legend>' +
    options.metrics.map(k => input(trustLabel(k), prefix + "." + k, "", "number",
      'min="0" step="' + (k === "spend_usd" ? "0.000001" : "1") + '"')).join("") + '</fieldset>';
}
function takeMetrics(b, prefix) {
  const metrics = {};
  for (const key of options.metrics) {
    const name = prefix + "." + key;
    if (b[name] !== undefined && b[name] !== "") metrics[key] = Number(b[name]);
    delete b[name];
  }
  return metrics;
}
function clean(b) {
  return Object.fromEntries(Object.entries(b).filter(([, value]) => value !== ""));
}
function contextFields(requiredTask) {
  const context = requiredTask ? required : optional;
  return context("bot_id") + context("task_id") + optional("store_id") + optional("org_id");
}
function tokenInput(needed) {
  return field(tr("leaseToken"), "lease_token", "password", 'autocomplete="off"' + (needed ? " required" : ""));
}
function dryForm() {
  return '<div class="pad"><p>' + tr("dryHelp") + '</p>' +
    controls("dry", required("action") +
      (trustFlags.risk_tiers ? menu("risk_tier", options.risks, "", "automatic") : "") +
      '<label>' + tr("payload") + '<textarea name="payload" rows="2" placeholder="{}"></textarea></label>' +
      '<div class="row">' + contextFields(false) + (trustFlags.approvals ? optional("approval_id") : "") +
      (trustFlags.scoped_leases ? tokenInput(false) : "") + '</div>' + metricFields("usage") +
      '<div id="decision"></div>', "dry_run") + '</div>';
}
function decisionView(d) {
  const error = d.code && catalogs[lang]["trust.error." + d.code];
  return '<div class="row">' + esc(d.action) + tag(d.risk_tier) + tag(d.decision, d.decision === "allow") +
    '</div>' + (d.code ? note(error || t("requestFailed")) : "") +
    '<h2>' + tr("preview") + '</h2>' + displayJson(d.preview) +
    '<h2>' + tr("effects") + '</h2>' + displayJson(d.side_effects) + headroomRows(d);
}
async function downloadAudit(params, format) {
  const result = await trustApi(queryPath("audit/export", { ...params, format }), undefined, "GET", format === "csv");
  const blob = format === "csv" ? result : new Blob([JSON.stringify(result)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "blasto-audit." + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
document.onsubmit = async event => {
  const f = event.target, kind = f.dataset.trust;
  if (!kind) return;
  event.preventDefault();
  if (!trustFlags || current !== 8) return;
  const output = f.querySelector("output"), submitter = event.submitter || f.querySelector("button");
  output.textContent = "";
  if (submitter.disabled) return;
  submitter.disabled = true;
  try {
    const b = clean(Object.fromEntries(new FormData(f)));
    if (kind === "filter") {
      if (b.rowLimit) {
        b.limit = b.rowLimit;
        delete b.rowLimit;
      }
      for (const k of ["from", "to"]) if (b[k]) b[k] = new Date(b[k]).toISOString();
      if (submitter.value) return await downloadAudit(b, submitter.value);
      filters[section] = b;
      await refreshTrust();
    } else if (kind === "pause") {
      const { drained } = await trustApi("kill-switch/pause", b);
      output.textContent = t("trust.drained", {
        jobs: amount(drained.jobs), approvals: amount(drained.approvals), leases: amount(drained.leases),
      });
      if (current === 8 && f.isConnected) await refreshTrust();
    } else if (kind === "dry") {
      const result = f.querySelector("#decision");
      result.innerHTML = "";
      if (b.payload) b.payload = JSON.parse(b.payload);
      const usage = takeMetrics(b, "usage");
      if (Object.keys(usage).length) b.usage = usage;
      if (b.lease_token) f.elements.namedItem("lease_token").value = "";
      result.innerHTML = decisionView(await trustApi("dry-run", b));
    }
  } catch (error) {
    output.textContent = errorText(error);
  } finally {
    submitter.disabled = false;
  }
};

function trustDialog(title, fields, save, submitKey = "save") {
  show(trustLabel(title), form(fields, trustLabel(submitKey)));
  const dialogForm = modal.querySelector("form");
  submit(async b => {
    const user = trustUser;
    const message = await save(clean(b));
    if (user !== trustUser || !dialogForm.isConnected) return;
    modal.close();
    modal.replaceChildren();
    toast(message || tr("saved"));
    await refreshTrust();
  });
  return dialogForm;
}
function capsDialog(id) {
  const policy = policies.find(p => p.id === id);
  const selectedBot = policy ? policy.bot_id : filters.hard_caps?.bot_id;
  const f = trustDialog("setCaps", "<p>" + tr("capHelp") + "</p>" +
    menu("scope", options.scopes, policy?.scope || (selectedBot ? "bot" : "user")) + optional("bot_id", selectedBot) +
    options.periods.map(metricFields).join(""), async b => {
      for (const period of options.periods) b[period] = takeMetrics(b, period);
      const user = trustUser;
      await trustApi("caps", b, "PUT");
      if (user !== trustUser) return;
      if (b.bot_id) filters.hard_caps = { bot_id: b.bot_id };
      const filter = $('#trust input[name="bot_id"]');
      if (filter && b.bot_id) filter.value = b.bot_id;
    });
  const scope = f.elements.namedItem("scope"), bot = f.elements.namedItem("bot_id");
  function loadPolicy() {
    targetField(scope, "bot_id", scope.value === "bot");
    const existing = policies.find(p => p.scope === scope.value && (p.scope !== "bot" || p.bot_id === bot.value));
    for (const period of options.periods)
      for (const key of options.metrics)
        f.elements.namedItem(period + "." + key).value = existing?.[period][key] ?? "";
  }
  scope.onchange = bot.oninput = loadPolicy;
  loadPolicy();
}
function ruleDialog(id) {
  const r = rules.find(rule => rule.id === id);
  trustDialog("setRule", required("bot_id", r?.bot_id) + required("service", r?.service) +
    menu("signal", options.signals, r?.signal) +
    input(tr("threshold"), "threshold", r?.threshold, "number", 'required min="1" max="10000"') +
    input(tr("window_seconds"), "window_seconds", r?.window_seconds ?? 60, "number", 'required min="1" max="86400"'),
    async b => {
      await trustApi("breakers", { ...b, threshold: Number(b.threshold), window_seconds: Number(b.window_seconds) }, "PUT");
    });
}
function leaseDialog(verify) {
  const title = verify ? "verify" : "issueLease";
  show(tr(title), form(contextFields(true) + required("scopes") + "<p>" + tr("scopeHelp") + "</p>" +
    (verify ? tokenInput(true) : input(tr("ttl"), "ttl_seconds", 300, "number", 'required min="1" max="900"')), tr(title)));
  const dialogForm = modal.querySelector("form");
  submit(async values => {
    const user = trustUser, b = clean(values);
    b.scopes = b.scopes.split(",").map(s => s.trim());
    if (!verify) b.ttl_seconds = Number(b.ttl_seconds);
    const result = await trustApi(verify ? "leases/verify" : "leases", b);
    if (user !== trustUser) return;
    const l = result.lease;
    leases.set(l.id, l);
    if (dialogForm.isConnected) {
      modal.close();
      modal.replaceChildren();
      if (verify) toast(tr("verified"));
      else show(tr("leaseToken"), "<p>" + tr("once") + "</p><pre>" + esc(result.lease_token) + "</pre>");
    }
    if (current === 8) await refreshTrust();
  });
}
modal.onclose = () => { if (!modal.open) modal.replaceChildren(); };

async function trustClick(action, item, button) {
  const id = item === undefined ? undefined : decodeURIComponent(item);
  if (action === "reload") return render();
  if (action === "default") return choosePrincipal("");
  if (!trustFlags || current !== 8) return;
  if (action === "section") {
    section = id;
    return render();
  }
  if (action === "caps") return capsDialog(id);
  if (action === "rule") return ruleDialog(id);
  if (action === "issue" || action === "verify") return leaseDialog(action === "verify");
  if (action === "revoke") {
    return trustDialog("revoke", (id ? note(id) : required("leaseId")) + reasonField(false), async b => {
      const user = trustUser;
      const { lease } = await trustApi("leases/" + encodeURIComponent(id || b.leaseId) + "/revoke", { reason: b.reason });
      if (user === trustUser) leases.set(lease.id, lease);
    }, "revoke");
  }
  if (action === "reset" || action === "resume") {
    const stop = stops.find(s => s.id === id), rule = rules.find(r => r.id === id);
    const target = action === "resume" ? scopeText(stop) : esc(rule.bot_id) + " · " + esc(rule.service) + " · " + trustLabel(rule.signal);
    return trustDialog(action, "<p>" + target + "</p>" + reasonField(true), async b => {
      if (action === "reset") {
        await trustApi("breakers/" + item + "/reset", b);
        return tr("afterReset");
      }
      b.scope = stop.scope;
      if (options.targeted.includes(stop.scope)) b.scope_id = stop.scope_id;
      await trustApi("kill-switch/resume", b);
      return tr("resumed");
    }, action);
  }
  if (button.disabled) return;
  button.disabled = true;
  const generation = trustGeneration;
  try {
    if (action === "undo") {
      const result = await trustApi("audit/" + item + "/undo", {});
      toast(t("trust.undone", { id: result.audit_id }));
    } else if (action === "approve" || action === "deny") {
      await trustApi("approvals/" + item + "/" + action, {});
      toast(tr(action === "approve" ? "approved" : "denied"));
    }
    if (generation === trustGeneration) await refreshTrust();
  } finally {
    button.disabled = false;
  }
}
`;
