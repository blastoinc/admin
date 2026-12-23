import { errorMessage } from "./i18n.ts";
import { check, Failure, object, type Body } from "./input.ts";
import type { Language } from "./languages.ts";

export interface CoreConfig {
  CORE_URL?: string;
  CORE_API_TOKEN?: string;
  BLASTO_CORE_URL?: string;
  BLASTO_CORE_TOKEN?: string;
  BLASTO_CORE_USER_IDS?: string;
}

export const trustOptions = {
  risks: ["read", "write_reversible", "high_risk"],
  statuses: ["pending", "approved", "denied", "consumed", "cancelled"],
  surfaces: ["api", "web", "desktop", "mobile", "admin", "carplay", "worker", "pulse", "vibe"],
  metrics: ["spend_usd", "tokens", "tool_calls", "outbound_actions"],
  periods: ["daily", "monthly"],
  scopes: ["user", "tenant", "bot"],
  stopScopes: ["user", "bot", "store", "org", "tenant", "global"],
  targeted: ["bot", "store", "org"],
  signals: ["error", "invariant"],
};

const flags = [
  "risk_tiers", "approvals", "hard_caps", "audit", "undo", "scoped_leases",
  "secret_redaction", "kill_switch", "dry_run", "circuit_breakers",
] as const;
type Feature = typeof flags[number];
type Capabilities = Record<Feature, boolean> & { api_version: "v1"; base: "/api/trust" };
const noStore = { "Cache-Control": "no-store" };

async function discover(origin: string): Promise<Capabilities | null> {
  const response = await fetch(origin + "/api/capabilities", {
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error();
  const data = await response.json<{
    ok?: boolean;
    api_version?: string;
    capabilities?: { trust_guardrails?: Partial<Capabilities> };
  }>();
  const trust = data.capabilities?.trust_guardrails;
  if (data.ok === false || data.api_version !== "2026-12-22" || trust?.api_version !== "v1" ||
      trust.base !== "/api/trust") return null;
  const result = {} as Capabilities;
  result.api_version = trust.api_version;
  result.base = trust.base;
  for (const flag of flags) result[flag] = trust[flag] === true;
  return result;
}

const auditQuery = "actor bot tenant action risk_tier surface from to q limit";
const context = "bot_id task_id store_id org_id";
const routes: Record<string, [Feature, string, string]> = {
  // Capability, permitted query or body fields, and v1 success fields.
  "GET approvals": ["approvals", "status bot user risk_tier", "approvals"],
  "POST approvals/:id/approve": ["approvals", "reason", "approval"],
  "POST approvals/:id/deny": ["approvals", "reason", "approval"],
  "GET caps": ["hard_caps", "", "policies"],
  "PUT caps": ["hard_caps", "scope bot_id daily monthly", "policy audit_id"],
  "GET usage": ["hard_caps", "bot_id", "headroom alerts frozen"],
  "GET audit": ["audit", auditQuery, "entries"],
  "GET audit/export": ["audit", auditQuery + " format", "entries"],
  "POST audit/:id/undo": ["undo", "reason", "undone audit_id"],
  "POST leases": ["scoped_leases", context + " scopes ttl_seconds", "lease lease_token audit_id"],
  "POST leases/verify": ["scoped_leases", context + " scopes lease_token", "valid lease"],
  "POST leases/:id/revoke": ["scoped_leases", "reason", "lease"],
  "GET kill-switch": ["kill_switch", "", "paused stops"],
  "POST kill-switch/pause": ["kill_switch", "scope scope_id reason", "stop drained"],
  "POST kill-switch/resume": ["kill_switch", "scope scope_id reason", "resumed"],
  "GET breakers": ["circuit_breakers", "", "rules alerts"],
  "PUT breakers": ["circuit_breakers", "bot_id service signal threshold window_seconds", "rule"],
  "POST breakers/:id/reset": ["circuit_breakers", "reason", "rule"],
  "POST dry-run": ["dry_run", context + " action payload risk_tier usage approval_id lease_token",
    "action risk_tier decision code approval headroom preview side_effects audit_id"],
};

function routePath(path: string) {
  const parts = path.split("/");
  if (parts.length !== 3) return { key: path, path };
  let id: string;
  try {
    id = decodeURIComponent(parts[1]);
  } catch {
    throw new Failure("Invalid ID");
  }
  check(id && id !== "." && id !== "..", "Invalid ID");
  const [group, , op] = parts;
  return { key: group + "/:id/" + op, path: group + "/" + encodeURIComponent(id) + "/" + op };
}

function validText(value: unknown) {
  return typeof value === "string" && !!value.trim();
}

function integer(n: unknown, max: number) {
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 && n <= max;
}

function validateMetrics(input: unknown) {
  for (const [key, n] of Object.entries(object(input))) {
    check(trustOptions.metrics.includes(key) && typeof n === "number" && n >= 0);
    check(key === "spend_usd"
      ? Number.isFinite(n) && Number(n.toFixed(6)) === n
      : Number.isSafeInteger(n));
  }
}

function writeBody(key: string, fields: string, input: Body) {
  const { locale, surface, ...b } = input;
  check(surface === undefined || surface === "admin");
  const allowed = fields.split(" ");
  for (const name of Object.keys(b)) check(allowed.includes(name));
  for (const name of context.split(" ").concat("scope_id", "approval_id", "lease_token"))
    if (name in b) check(validText(b[name]));
  if (b.reason !== undefined)
    check(typeof b.reason === "string" && b.reason.length <= 1000);
  if (key.endsWith("/resume") || key.endsWith("/reset")) check(validText(b.reason));
  switch (key) {
    case "caps":
      check(trustOptions.scopes.some(s => s === b.scope));
      check(b.scope === "bot" ? validText(b.bot_id) : b.bot_id === undefined);
      for (const period of trustOptions.periods)
        if (period in b) validateMetrics(b[period]);
      break;
    case "leases":
    case "leases/verify":
      check(validText(b.bot_id) && validText(b.task_id));
      check(Array.isArray(b.scopes) && b.scopes.length &&
        b.scopes.every(s => typeof s === "string" && /^[a-z0-9_-]+:[a-z0-9_-]+$/.test(s)));
      if (key === "leases/verify") check(validText(b.lease_token));
      if ("ttl_seconds" in b) check(integer(b.ttl_seconds, 900));
      break;
    case "kill-switch/pause":
    case "kill-switch/resume":
      check(typeof b.scope === "string" && trustOptions.stopScopes.includes(b.scope));
      check(trustOptions.targeted.includes(b.scope) ? validText(b.scope_id) : b.scope_id === undefined);
      break;
    case "breakers":
      check(validText(b.bot_id) && validText(b.service));
      check(trustOptions.signals.some(s => s === b.signal) && integer(b.threshold, 10000));
      if ("window_seconds" in b) check(integer(b.window_seconds, 86400));
      break;
    case "dry-run":
      check(validText(b.action));
      if ("risk_tier" in b) check(trustOptions.risks.some(r => r === b.risk_tier));
      if ("usage" in b) validateMetrics(b.usage);
      if ("payload" in b) object(b.payload);
  }
  if (key !== "caps" && key !== "breakers") b.surface = "admin";
  return JSON.stringify(b);
}

function validateQuery(params: URLSearchParams, fields: string) {
  const allowed = fields.split(" ");
  for (const [key, value] of params) {
    check(key && allowed.includes(key) && value && params.getAll(key).length === 1);
    if (key === "format") check(["csv", "json"].includes(value));
    if (key === "limit") check(/^\d+$/.test(value) && integer(Number(value), 1000));
    if (key === "risk_tier") check(trustOptions.risks.includes(value));
    if (key === "status") check(trustOptions.statuses.includes(value));
    if (key === "surface") check(trustOptions.surfaces.includes(value));
    if (key === "from" || key === "to")
      check(value.endsWith("Z") && Number.isFinite(Date.parse(value)));
  }
}

function pick(data: Body, names: string) {
  return Object.fromEntries(names.split(" ").filter(k => k in data).map(k => [k, data[k]]));
}

function problem(locale: Language, status: number, code: string, data: Body = {}) {
  return Response.json({
    ok: false, api_version: "v1", code, error: data.error ?? code, locale,
    message: errorMessage(locale, "trust.error." + code),
    ...pick(data, "approval alerts headroom frozen metric mfa"),
  }, { status, headers: noStore });
}

export async function trustRequest(
  request: Request, input: Body, env: CoreConfig, locale: Language,
) {
  const url = new URL(request.url);
  const { key, path } = routePath(url.pathname.slice("/api/admin/trust/".length));
  const method = request.method;
  const discovery = method === "GET" && key === "capabilities";
  const route = routes[method + " " + key];
  check(discovery || route, "Not found", 404);
  const userIds = (env.BLASTO_CORE_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
  const user = request.headers.get("X-Blasto-User-Id");
  if (user !== null && !userIds.includes(user)) return problem(locale, 403, "forbidden");

  try {
    const coreUrl = env.CORE_URL || env.BLASTO_CORE_URL;
    const core = coreUrl && new URL(coreUrl);
    const token = env.CORE_API_TOKEN || env.BLASTO_CORE_TOKEN;
    const enabled = core && core.protocol === "https:" && !core.username && !core.password &&
      core.pathname === "/" && !core.search && !core.hash && token;
    const trust = enabled && core ? await discover(core.origin) : null;
    if (discovery)
      return Response.json({
        ok: true, api_version: "1", trust_guardrails: trust, user_ids: trust ? userIds : [],
      }, { headers: noStore });

    const [feature, fields, result] = route;
    if (!core || !trust || !trust[feature] || (feature === "undo" && !trust.audit))
      return problem(locale, 503, "unavailable");
    if ((!trust.risk_tiers && ("risk_tier" in input || url.searchParams.has("risk_tier"))) ||
        (!trust.scoped_leases && "lease_token" in input) ||
        (!trust.approvals && "approval_id" in input))
      return problem(locale, 503, "unavailable");
    validateQuery(url.searchParams, method === "GET" ? fields : "");
    const csv = url.searchParams.get("format") === "csv";
    const headers = new Headers({
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "X-Blasto-Surface": "admin",
      Origin: core.origin,
    });
    if (user) headers.set("X-Blasto-User-Id", user);
    const response = await fetch(core.origin + trust.base + "/" + path + url.search, {
      method, headers, redirect: "error", signal: AbortSignal.timeout(15000),
      body: method === "GET" ? undefined : writeBody(key, fields, input),
    });
    if (response.status === 200 && csv) {
      if (!/^text\/csv\b/i.test(response.headers.get("Content-Type") || ""))
        return problem(locale, 502, "upstream");
      return new Response(response.body, { headers: {
        ...noStore, "Content-Type": "text/csv;charset=utf-8",
        "Content-Disposition": 'attachment; filename="blasto-audit.csv"',
      } });
    }
    const data = await response.json<Body>();
    if (data.api_version === "v1") {
      if (response.status === 200 && data.ok === true)
        return Response.json({ ok: true, api_version: "v1", ...pick(data, result) }, { headers: noStore });
      if (!response.ok && data.ok === false && typeof data.code === "string")
        return problem(locale, response.status, data.code, data);
    }
    return problem(locale, 502, "upstream");
  } catch (e) {
    if (e instanceof Failure) return problem(locale, 400, "invalid_request");
    return problem(locale, 502, "upstream");
  }
}
