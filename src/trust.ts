import { errorMessage } from "./i18n.ts";
import { check, Failure, type Body } from "./input.ts";
import type { Language } from "./languages.ts";
import { call, encoded, flag, read, rule } from "./rules.ts";

export interface CoreConfig {
  CORE_URL?: string;
  CORE_API_TOKEN?: string;
  BLASTO_CORE_URL?: string;
  BLASTO_CORE_TOKEN?: string;
  BLASTO_CORE_USER_IDS?: string;
}

// The lists, routes and request rules live in blasto/trust.blasto.
const words = (name: string) => call("trust.words", name).split(" ");
export const trustOptions = {
  risks: words("risks"),
  statuses: words("statuses"),
  surfaces: words("surfaces"),
  metrics: words("metrics"),
  periods: words("periods"),
  scopes: words("scopes"),
  stopScopes: words("stopScopes"),
  targeted: words("targeted"),
  signals: words("signals"),
};
const flags = words("flags") as Feature[];
type Feature = "risk_tiers" | "approvals" | "hard_caps" | "audit" | "undo" | "scoped_leases" |
  "secret_redaction" | "kill_switch" | "dry_run" | "circuit_breakers";
type Route = { feature: Feature | ""; fields: string; result: string };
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
  if (!trust || !flag("trust.contract", data.ok !== false, String(data.api_version), String(trust.api_version), String(trust.base)))
    return null;
  const result = {} as Capabilities;
  result.api_version = "v1";
  result.base = "/api/trust";
  for (const flag of flags) result[flag] = trust[flag] === true;
  return result;
}

function routePath(path: string) {
  const parts = path.split("/");
  if (parts.length !== 3) return { key: path, path };
  let id: string;
  try {
    id = decodeURIComponent(parts[1]);
  } catch {
    throw new Failure("Invalid ID");
  }
  rule("trust.id", id);
  const [group, , op] = parts;
  return { key: group + "/:id/" + op, path: group + "/" + encodeURIComponent(id) + "/" + op };
}

// The shortest text of a finite number, written without an exponent.
function plainDecimal(v: number) {
  const text = String(v);
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/.exec(text);
  if (!match) return text;
  const [, sign, whole, fraction = "", exponent] = match;
  const digits = whole + fraction, point = whole.length + Number(exponent);
  if (point <= 0) return sign + "0." + "0".repeat(-point) + digits;
  if (point >= digits.length) return sign + digits + "0".repeat(point - digits.length);
  return sign + digits.slice(0, point) + "." + digits.slice(point);
}
// Describe each value to Blasto by its kind, text and size or amount.
function described(name: string, v: unknown) {
  const row = (kind: string, text = "", value = 0) => ({ name, kind, text, value });
  if (typeof v === "string") return row(v.trim() ? "text" : "blank", v, v.length);
  if (Array.isArray(v)) return row("list", "", v.length);
  if (v && typeof v === "object") return row("object");
  if (typeof v !== "number") return row("other");
  if (Number.isSafeInteger(v)) return row("integer", "", v);
  // JSON reads 1e309 as Infinity, which would reach Core as null.
  if (!Number.isFinite(v)) return row("other");
  // Blasto decides how many decimals money may have. Send the plain decimal text.
  return row("number", plainDecimal(v), Math.sign(v));
}
function writeBody(key: string, fields: string, input: Body) {
  const { locale, surface, ...b } = input;
  check(surface === undefined || surface === "admin");
  const rows = Object.entries(b).flatMap(([name, v]) => [
    described(name, v),
    ...(name === "scopes" && Array.isArray(v) ? v.map((item) => described("scopes.item", item)) : []),
    ...(["daily", "monthly", "usage"].includes(name) && v && typeof v === "object"
      ? Object.entries(v).map(([metric, n]) => described(name + "." + metric, n)) : []),
  ]);
  check(rows.length <= 1000);
  rule("trust.body", key, fields, encoded(rows), ...Object.keys(b));
  if (flag("trust.tagged", key)) b.surface = "admin";
  return JSON.stringify(b);
}

function validateQuery(params: URLSearchParams, fields: string) {
  // No route has this many fields, so a longer query already repeats or adds one.
  rule("trust.query", fields, ...[...params].slice(0, 20).flatMap(([name, value]) =>
    [name, value, Number.isFinite(Date.parse(value))]));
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
  const { feature, fields, result } = read<Route>("trust.route", method + " " + key);
  check(discovery || feature, "Not found", 404);
  const userIds = (env.BLASTO_CORE_USER_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
  const user = request.headers.get("X-Blasto-User-Id");
  if (!flag("trust.principal", user !== null, user ?? "", ...userIds)) return problem(locale, 403, "forbidden");

  try {
    const coreUrl = env.CORE_URL || env.BLASTO_CORE_URL;
    const core = coreUrl && new URL(coreUrl);
    const token = env.CORE_API_TOKEN || env.BLASTO_CORE_TOKEN;
    const enabled = core && flag("trust.origin", core.protocol, !!(core.username || core.password),
      core.pathname, !!(core.search || core.hash), !!token);
    const trust = enabled && core ? await discover(core.origin) : null;
    if (discovery)
      return Response.json({
        ok: true, api_version: "1", trust_guardrails: trust, user_ids: trust ? userIds : [],
      }, { headers: noStore });

    if (!core || !trust || !feature || !flag("trust.ready", trust[feature],
      feature === "undo", trust.audit,
      "risk_tier" in input || url.searchParams.has("risk_tier"), trust.risk_tiers,
      "lease_token" in input, trust.scoped_leases, "approval_id" in input, trust.approvals))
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
    const answer = call("trust.reply", data.api_version === "v1" ? "v1" : "", response.status,
      data.ok === true, data.ok === false, typeof data.code === "string");
    if (answer === "pass")
      return Response.json({ ok: true, api_version: "v1", ...pick(data, result) }, { headers: noStore });
    if (answer === "refuse") return problem(locale, response.status, data.code as string, data);
    return problem(locale, 502, "upstream");
  } catch (e) {
    if (e instanceof Failure) return problem(locale, 400, "invalid_request");
    return problem(locale, 502, "upstream");
  }
}
