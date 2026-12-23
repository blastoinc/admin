import { signupRoute, signup } from "./signup.ts";
import { version, type Recovery } from "./migrations.ts";
import {
  DEFAULT_LANGUAGE,
  negotiatedLanguage,
  normalizeLanguage,
  type Language,
} from "./languages.ts";
import { translate, errorMessage } from "./i18n.ts";
import { formatDateTime, timestampOptions } from "./datetime.ts";
import { authenticate, token } from "./auth.ts";
import {
  products,
  day,
  describe,
  issue,
  limits,
  plans,
  tenant,
  verifyOffline,
  type Tenant,
  type License,
  type Invite,
} from "./licensing.ts";
import {
  available,
  catalog,
  change,
  initialBilling,
  quote,
  updatePolicy,
  type Billing,
} from "./billing.ts";
import { deliver, type Config } from "./email.ts";
import { trustRequest, type CoreConfig } from "./trust.ts";
import {
  Failure,
  bool,
  check,
  choice,
  date,
  email,
  num,
  object,
  str,
  type Body,
} from "./input.ts";
type Run = <T>(fn: () => Promise<T>) => Promise<T>;
type Atomic = <T>(fn: () => T) => T;
type Result = {
  data: object;
  cookie?: string;
  alert?: [string, string];
  mail?: [string, string, string];
};
const now = () => new Date().toISOString();
const after = (days: number, start = Date.now()) =>
  new Date(start + days * day).toISOString();
function failure(e: unknown, request: Request, locale: Language) {
  const envelope = /^\/api\/(health$|migrations\/|updates\/|recovery\/)/.test(
    new URL(request.url).pathname,
  )
    ? version
    : { api_version: "1" };
  const error = e instanceof Failure ? e.message : "Internal error";
  return Response.json(
    {
      ok: false,
      ...envelope,
      error,
      message: errorMessage(locale, error),
      locale,
    },
    {
      status: e instanceof Failure ? e.status : 500,
      headers: e instanceof Failure && e.retryAfter
        ? { "Retry-After": String(e.retryAfter) } : undefined,
    },
  );
}
export async function handle(
  request: Request,
  s: SyncKvStorage,
  env: Config & CoreConfig = {},
  run: Run = (fn) => fn(),
  atomic: Atomic = (fn) => fn(),
  recovery?: Recovery,
  waitUntil?: (task: Promise<void>) => void,
) {
  const path = new URL(request.url).pathname;
  const signupPath = signupRoute.test(path);
  const redeemInvite = signupPath && path.endsWith("/redeem");
  const origin = request.headers.get("Origin");
  const response = signupPath && request.method === "OPTIONS"
    ? new Response(null, { status: 204 })
    : await dispatch();
  if (signupPath && !redeemInvite) {
    response.headers.append("Vary", "Origin");
    const allowed = ["https://blasto.dev", "https://www.blasto.dev",
      ...(env.ALLOWED_ORIGINS ?? "").split(",").map(value => value.trim())];
    if (origin && origin !== "*" && allowed.includes(origin)) {
      response.headers.set("Access-Control-Allow-Origin", origin);
      response.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
      response.headers.set("Access-Control-Allow-Headers", "Content-Type");
    }
  }
  return response;

  async function dispatch() {
    let locale = negotiatedLanguage(request) ?? DEFAULT_LANGUAGE;
    try {
      const url = new URL(request.url),
        method = request.method;
      let b: Body = {};
      if (method !== "GET") {
        if (redeemInvite) {
          const secret = env.BLASTO_INVITE_SERVICE_SECRET;
          check(secret && secret.trim(), "INVITE_SERVICE_UNAVAILABLE", 503);
          const supplied = request.headers.get("X-Blasto-Service-Secret") ||
            request.headers.get("Authorization")?.match(/^Bearer +(.+)$/i)?.[1] || "";
          const digest = async (value: string) => new Uint8Array(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
          );
          const [actual, expected] = await Promise.all([digest(supplied), digest(secret)]);
          let difference = 0;
          for (let i = 0; i < expected.length; i++) difference |= actual[i] ^ expected[i];
          check(!difference && origin === null && !request.headers.has("Sec-Fetch-Mode"),
            "INVITE_SERVICE_UNAUTHORIZED", 401);
        }
        check(signupPath || !origin || origin === url.origin, "Cross-origin request", 403);
        check(
          Number(request.headers.get("content-length") || 0) <= 65536,
          "Payload too large",
          413,
        );
        const raw = await request.text();
        if (raw) {
          check(
            request.headers.get("content-type")?.split(";")[0] ===
              "application/json" && raw.length <= 65536,
            "Expected JSON",
          );
          try {
            b = object(JSON.parse(raw));
          } catch {
            throw new Failure("Invalid JSON");
          }
        }
      }
      locale = normalizeLanguage(b.locale) ?? locale;
      const result = await run(async () => {
        try {
          await recovery?.boot(
            method === "POST" &&
              url.pathname === "/api/migrations/run" &&
              b.dry_run === true,
          );
          return await route(
            request,
            url.pathname,
            b,
            s,
            env,
            atomic,
            locale,
            recovery,
          );
        } catch (e) {
          return failure(e, request, locale);
        }
      });
      if (result instanceof Response) return result;
      if ("trust" in result) return await result.trust();
      if (result.alert) {
        const task = deliver(env, s, env.WAITLIST_ALERT_EMAIL || "hello@blasto.dev", ...result.alert)
          .then(() => {}, () => {});
        waitUntil?.(task);
      }
      const delivery = result.mail
        ? await deliver(env, s, ...result.mail)
        : undefined;
      const headers = new Headers({ "Cache-Control": "no-store" });
      if (result.cookie) headers.set("Set-Cookie", result.cookie);
      return Response.json(
        { ok: true, api_version: "1", ...result.data, delivery },
        { headers },
      );
    } catch (e) {
      return failure(e, request, locale);
    }
  }
}
async function route(
  req: Request,
  path: string,
  b: Body,
  s: SyncKvStorage,
  env: Config & CoreConfig,
  atomic: Atomic,
  locale: Language,
  recovery?: Recovery,
): Promise<Result | { trust: () => Promise<Response> }> {
  const method = req.method,
    action = method + " " + path;
  const all = <T>(prefix: string, limit?: number) =>
    Array.from(
      s.list<T>({ prefix: prefix + ":", reverse: true, limit }),
      (x) => x[1],
    );
  const tenants = () => all<Tenant>("tenant"),
    licenses = () =>
      all<License>("license").sort((a, b) =>
        b.issued_at.localeCompare(a.issued_at),
      );
  const audit = (id = "", event = action) => {
    const created_at = now();
    s.put("audit:" + created_at + crypto.randomUUID(), {
      created_at,
      action: event,
      id,
    });
  };
  const billing = s.get<Billing>("billing") ?? initialBilling();
  function secret() {
    const key = env.LICENSE_SIGNING_SECRET || s.get<string>("secret");
    if (key) return key;
    const generated = token();
    s.put("secret", generated);
    return generated;
  }
  function summary(l: License) {
    const t = s.get<Tenant>("tenant:" + l.tenant_id);
    const info = describe(
      l,
      !t || t.status === "revoked" || l.status === "revoked"
        ? "revoked"
        : t.status === "suspended"
          ? "suspended"
          : l.status,
    );
    return {
      ...info,
      grace_until:
        info.expires_at &&
        ["team", "enterprise", "pro"].includes(l.plan) &&
        ["active", "expired"].includes(info.status)
          ? after(
              billing.policy.payment_offline_grace_days,
              Date.parse(info.expires_at),
            )
          : null,
    };
  }
  if (action === "GET /api/health" && recovery)
    return { data: recovery.health() };
  if (action === "GET /api/capabilities")
    return {
      data: {
        invite_codes: true,
        waitlist: true,
        invite_only_signup: true,
        capabilities: [
          "billing.catalog",
          "licenses.verify",
          "licenses.redeem",
          "licenses.offline",
          ...version.capabilities,
          "trust_guardrails.client",
          "invite_codes",
          "waitlist",
          "invite_only_signup",
        ],
        plans,
        products,
      },
    };
  if (action === "GET /api/billing/catalog") return { data: catalog(billing) };
  if (action === "POST /api/licenses/verify") {
    check(b.license_key || b.tenant_id, "Supply license_key or tenant_id");
    let l: License | undefined;
    if (b.license_key !== undefined) {
      const info = await verifyOffline(str(b.license_key), secret());
      if (info) l = s.get<License>("license:" + info.license_id);
      if (l?.license_key !== b.license_key) l = undefined;
    } else {
      const matches = licenses().filter((x) => x.tenant_id === b.tenant_id);
      l = matches.find((x) => summary(x).valid) ?? matches[0];
    }
    if (l && (b.tenant_id === undefined || b.tenant_id === l.tenant_id))
      return { data: summary(l) };
    return {
      data: {
        valid: false,
        status: "invalid",
        plan: null,
        is_comped: false,
        is_trial: false,
        trial_days_remaining: null,
        expires_at: null,
        entitlements: null,
        grace_until: null,
        tenant_id: null,
        license_id: null,
      },
    };
  }
  const redeem = action === "POST /api/licenses/redeem";
  const isSignup = signupRoute.test(path);
  if (!redeem && !isSignup) {
    const auth = await authenticate(s, req, action, b);
    if (auth) {
      if (method === "POST") audit();
      if (action === "GET /api/auth/session")
        return { data: { ...auth.data, locale } };
      return auth;
    }
  }
  const operation = await recovery?.route(action, b);
  if (operation) return { data: operation };
  check(
    !recovery?.safe || method === "GET",
    "Blasto Admin is in safe mode",
    503,
  );
  // Authorize inside the gate, then release it before waiting on Core.
  if (path.startsWith("/api/admin/trust/"))
    return { trust: () => trustRequest(req, b, env, locale) };
  if (isSignup || /^\/api\/(?:v1\/)?admin\/(invites|waitlist)(?:\/|$)/.test(path))
    return signup(s, new URL(req.url), method, b, locale, audit, atomic,
      req.headers.get("CF-Connecting-IP") || "unknown");
  if (action === "GET /api/admin/overview") {
    const rows = licenses()
      .map(summary)
      .filter((x) => x.valid);
    return {
      data: {
        active_tenants: tenants().filter(
          (t) => !["suspended", "revoked"].includes(t.status),
        ).length,
        active_trials: rows.filter((x) => x.is_trial).length,
        comped_licenses: rows.filter((x) => x.is_comped).length,
        expiring_soon: rows.filter(
          (x) =>
            x.expires_at && Date.parse(x.expires_at) <= Date.now() + 7 * day,
        ).length,
        total_licenses: licenses().length,
        active_codes: all<Invite>("code").filter(available).length,
        active_deals: billing.deals.filter(available).length,
      },
    };
  }
  if (action === "GET /api/admin/audit")
    return { data: { audit: all("audit", 500) } };
  if (action === "GET /api/admin/outbox")
    return { data: { outbox: all("outbox", 500) } };
  if (action === "GET /api/admin/billing")
    return { data: catalog(billing, true) };
  if (action === "POST /api/admin/billing/quote")
    return { data: quote(billing, b) };
  const match = path.match(
    /^\/api\/admin\/billing\/(products|bundles|deals)(?:\/([\w-]+))?$/,
  );
  if (
    action === "PUT /api/admin/billing/policy" ||
    (match && ["POST", "PATCH", "DELETE"].includes(method))
  ) {
    let key = "policy";
    if (match) key = change(billing, match[1], match[2], method, b);
    else billing.policy = updatePolicy(billing.policy, b);
    atomic(() => {
      s.put("billing", billing);
      audit(key);
    });
    return { data: { ...catalog(billing, true), id: key } };
  }
  const [, group, id, op] =
    path.match(
      /^\/api\/admin\/(tenants|licenses|codes)(?:\/([\w-]+)(?:\/(extend|status))?)?$/,
    ) ?? [];
  if (!id && method === "GET") {
    if (group === "tenants") return { data: { tenants: tenants() } };
    if (group === "licenses")
      return {
        data: {
          licenses: licenses().map((l) => ({
            ...l,
            ...summary(l),
            license_status: l.status,
          })),
        },
      };
    if (group === "codes")
      return {
        data: {
          codes: all<Invite>("code").map((x) => ({
            ...x,
            available: available(x),
          })),
        },
      };
  }
  if (
    action === "POST /api/admin/tenants" ||
    (group === "tenants" && id && !op && ["PATCH", "DELETE"].includes(method))
  ) {
    const old = id ? s.get<Tenant>("tenant:" + id) : undefined;
    check(!id || old, "Unknown tenant", 404);
    if (method === "DELETE") {
      atomic(() => {
        for (const l of licenses())
          if (l.tenant_id === id) s.delete("license:" + l.id);
        s.delete("tenant:" + id);
        audit(id);
      });
      return { data: {} };
    }
    const t = tenant(b, old);
    check(
      !tenants().some((x) => x.email === t.email && x.id !== id),
      "Email in use",
      409,
    );
    atomic(() => {
      s.put("tenant:" + t.id, t);
      audit(t.id);
    });
    return { data: { tenant: t } };
  }
  if (group === "codes" && id && !op && method === "DELETE") {
    check(s.delete("code:" + id), "Unknown code", 404);
    audit(id);
    return { data: {} };
  }
  if (action === "POST /api/admin/codes") {
    const plan = choice(b.plan, plans),
      to = b.email ? email(b.email) : null;
    check(!b.send_email || to, "Recipient email required");
    const code =
      "BLASTO-" +
      (plan === "free_comp" ? "FREE" : plan.toUpperCase()) +
      "-" +
      token().slice(0, 24).toUpperCase();
    const invite: Invite = {
      id: crypto.randomUUID(),
      code,
      plan,
      entitlements: limits(plan, b.entitlements),
      active: bool(b.active ?? true),
      max_redemptions: num(b.max_redemptions ?? 1, 1),
      redemptions_count: 0,
      expires_at: date(b.expires_at),
      duration_days:
        b.duration_days != null
          ? num(b.duration_days, 1, 3650)
          : plan === "trial"
            ? billing.policy.default_trial_days
            : null,
      notes: str(b.notes ?? ""),
      created_at: now(),
    };
    atomic(() => {
      s.put("code:" + invite.id, invite);
      audit(invite.id);
    });
    return {
      data: { code: invite },
      mail:
        to && b.send_email === true
          ? [to, translate(locale, "mailInvite"), code]
          : undefined,
    };
  }
  if (redeem || action === "POST /api/admin/licenses") {
    const code = redeem ? str(b.code, 1).toUpperCase() : "";
    const invite = redeem
      ? all<Invite>("code").find((x) => x.code === code)
      : undefined;
    check(
      !redeem || (invite && available(invite)),
      "Invalid, expired or exhausted invite",
    );
    const plan = invite?.plan ?? choice(b.plan, plans);
    const address = !redeem && b.tenant_id ? null : email(b.email);
    const old = address
      ? tenants().find((t) => t.email === address)
      : s.get<Tenant>("tenant:" + str(b.tenant_id));
    check(old || address, "Unknown tenant", 404);
    check(
      !old || !["revoked", "suspended"].includes(old.status),
      "Tenant blocked",
      403,
    );
    const status =
      plan === "trial" ? "trial" : plan === "free_comp" ? "comped" : "active";
    const t = tenant(
      old
        ? {
            name:
              redeem && old.name !== old.email
                ? old.name
                : (b.name ?? old.name),
            company:
              redeem && old.company ? old.company : (b.company ?? old.company),
            instance_urls: {
              ...old.instance_urls,
              ...object(b.instance_urls ?? {}),
              ...(redeem ? old.instance_urls : {}),
            },
            status: old.status === "active" ? "active" : status,
          }
        : {
            email: address,
            name: b.name,
            company: b.company,
            instance_urls: b.instance_urls,
            status,
          },
      old,
    );
    const duration = invite
      ? invite.duration_days
      : b.duration_days != null
        ? num(b.duration_days, 1, 3650)
        : plan === "trial"
          ? billing.policy.default_trial_days
          : null;
    const expires_at =
      (!redeem && date(b.expires_at)) || (duration ? after(duration) : null);
    const l = await issue(
      {
        tenant_id: t.id,
        license_id: crypto.randomUUID(),
        plan,
        issued_at: now(),
        expires_at,
        entitlements: invite?.entitlements ?? limits(plan, b.entitlements),
      },
      secret(),
    );
    atomic(() => {
      s.put("tenant:" + t.id, t);
      s.put("license:" + l.id, l);
      if (invite)
        s.put("code:" + invite.id, {
          ...invite,
          redemptions_count: invite.redemptions_count + 1,
        });
      audit(l.id, redeem ? "code.redeem" : "license.issue");
    });
    return {
      data: {
        license: { ...l, ...summary(l) },
        license_key: l.license_key,
        tenant_id: t.id,
      },
      mail:
        b.send_email === true
          ? [
              t.email,
              translate(locale, "mailWelcome", {
                plan: translate(locale, plan),
              }),
              l.license_key,
            ]
          : undefined,
    };
  }
  if (group === "licenses" && op && method === "POST") {
    const l = s.get<License>("license:" + id);
    check(l, "Unknown license", 404);
    const t = s.get<Tenant>("tenant:" + l.tenant_id);
    check(t, "Unknown tenant", 404);
    let mail: Result["mail"];
    if (op === "status")
      l.status =
        b.status === "restore"
          ? "active"
          : choice(b.status, ["active", "suspended", "revoked"] as const);
    else {
      check(
        l.plan === "trial" && l.status === "active",
        "Expected an active or expired trial",
      );
      l.expires_at = after(
        num(b.days ?? 14, 1, 3650),
        Math.max(Date.now(), Date.parse(l.expires_at!)),
      );
      l.license_key = (await issue(l, secret())).license_key;
      if (b.send_email === true)
        mail = [
          t.email,
          translate(locale, "mailTrial", {
            expiry: formatDateTime(l.expires_at, locale, {
              ...timestampOptions,
              timeZone: "UTC",
            }),
          }),
          l.license_key,
        ];
    }
    atomic(() => {
      s.put("license:" + id, l);
      audit(id, op === "status" ? "license." + l.status : "license.extend");
    });
    return { data: { license: { ...l, ...summary(l) } }, mail };
  }
  throw new Failure("Not found", 404);
}
