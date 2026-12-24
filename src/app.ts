import { invoke } from "./blasto-runtime.ts";
import { appSwitcher } from "./app-switcher.ts";
import type { KeyValues } from "./adapters/storage.ts";
import { signupRoute, signup } from "./signup.ts";
import { installer, installerRoute } from "./installer.ts";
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
  authorize,
  currentSession,
  handleBackchannelLogout,
  handleCallback,
  logout,
  passwordLogin,
  profileTheme,
  ssoPath,
  startLogin,
  validateSession,
  type CoreSession,
  type Run,
  type SsoConfig,
} from "./core-sso.ts";
import {
  products,
  day,
  describe,
  issue,
  limits,
  plans,
  tenant,
  verifyOffline,
  signManifest,
  verifyManifest,
  type Manifest,
  type Tenant,
  type License,
  type Invite,
} from "./licensing.ts";
import {
  available,
  catalog,
  change,
  normalizeBilling,
  quote,
  updatePolicy,
  updateTiers,
  type Billing,
} from "./billing.ts";
import { deliver, type Config } from "./email.ts";
import { verifyTurnstile } from "./turnstile.ts";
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
type Atomic = <T>(fn: () => T) => T;
type Result = {
  data: object;
  blocked?: boolean;
  cookie?: string;
  alert?: [string, string];
  mail?: [string, string, string];
  inviteMail?: boolean;
  // Sent in the background. The answer must not reveal whether there was a message.
  notice?: [to: string, subject: string, text: string, record: string];
};
// Work that must wait until the gate is released.
type Later = { later: (run: Run) => Promise<Response> };
// Ask Core about this session outside the gate, then run the route again.
type Recheck = { recheck: CoreSession };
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
      ...(error === "LICENSE_SUSPENDED" && { code: error }),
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
// Native requests use ADMIN_PUBLIC_URL, so also check the incoming Host.
const loopback = /^(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;
function localOrigin(origin: string) {
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === origin && loopback.test(url.host);
  } catch {
    return false;
  }
}

export async function handle(
  request: Request,
  s: KeyValues,
  env: Config & CoreConfig & SsoConfig = {},
  run: Run = (fn) => fn(),
  atomic: Atomic = (fn) => fn(),
  recovery?: Recovery,
  waitUntil?: (task: Promise<void>) => void,
) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const signupPath = signupRoute.test(path);
  const redeemInvite = signupPath && path.endsWith("/redeem");
  const origin = request.headers.get("Origin");
  const local = env.BLASTO_LOCAL_MODE === "true" && localOrigin(url.origin) &&
    loopback.test(request.headers.get("host") ?? url.host);
  const cors = local && origin !== null && localOrigin(origin);
  function finish(response: Response) {
    if (local) response.headers.append("Vary", "Origin");
    if (cors) {
      response.headers.set("Access-Control-Allow-Origin", origin);
      response.headers.set("Access-Control-Allow-Credentials", "true");
    }
    return response;
  }
  const response = (signupPath || cors) && method === "OPTIONS"
    ? finish(new Response(null, {
        status: 204,
        headers: cors ? {
          "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
          "Access-Control-Allow-Headers": "Content-Type",
        } : undefined,
      }))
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
      let b: Body = {};
      const action = method + " " + path;
      if (env.CORE_SSO_URL) {
        if (action === "GET " + ssoPath + "login")
          return finish(await startLogin(request, env, !local));
        if (action === "GET " + ssoPath + "callback")
          return finish(await handleCallback(request, s, env, !local, run));
        // Core signs this form post, so it has no session and is not JSON.
        if (action === "POST " + ssoPath + "backchannel-logout")
          return finish(await handleBackchannelLogout(request, s, env, run));
      }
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
        check(signupPath || !origin || origin === url.origin || cors, "Cross-origin request", 403);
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
      const turnstileAction = ({
        "POST /api/auth/login": "login",
        "POST /api/auth/setup": "setup",
        "POST /api/v1/installer/device/code": "device_code",
        "POST /api/v1/installer/device/approve": "device_approve",
      } as Record<string, string>)[action];
      if (turnstileAction)
        await verifyTurnstile(
          b["cf-turnstile-response"],
          env,
          request.headers.get("CF-Connecting-IP") || "unknown",
          turnstileAction,
          url.hostname,
        );
      if (env.CORE_SSO_URL && action === "POST /api/auth/login")
        return finish(await passwordLogin(b.username, b.password, s, env, !local, run));
      if (env.CORE_SSO_URL && action === "POST /api/auth/logout")
        return finish(await logout(request, s, env, !local, run, waitUntil));
      const work = () => run(async () => {
        try {
          await recovery?.boot(
            method === "POST" &&
              url.pathname === "/api/migrations/run" &&
              b.dry_run === true,
          );
          return await route(
            request,
            url,
            local,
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
      let result = await work();
      if (!(result instanceof Response) && "recheck" in result) {
        await validateSession(s, result.recheck, env, run);
        result = await work();
      }
      if (result instanceof Response) return finish(result);
      check(!("recheck" in result), "SSO_UNAVAILABLE", 503);
      if ("later" in result) return finish(await result.later(run));
      // Delivery waits outside the gate. Its record goes back through it to be committed.
      const outbox = {
        put: (key: string, value: unknown) => run(async () => s.put(key, value)),
      };
      const background = (...message: [string, string, string, string?]) => {
        const task = deliver(env, outbox, ...message).then(() => {}, () => {});
        waitUntil?.(task);
      };
      if (result.alert) background(env.WAITLIST_ALERT_EMAIL || "hello@blasto.dev", ...result.alert);
      if (result.notice) background(...result.notice);
      const delivery = result.mail
        ? await deliver(env, outbox, ...result.mail)
        : undefined;
      if (result.inviteMail) {
        const payload = (result.data as { data: Record<string, unknown> }).data;
        const status = JSON.parse(invoke("mailStatus", JSON.stringify({
          language: locale,
          attempted: Boolean(result.mail),
          delivery: delivery ?? "",
        }))) as { email_sent: boolean; email_error: string };
        payload.email_sent = status.email_sent;
        if (status.email_error) payload.email_error = status.email_error;
      }
      const headers = new Headers({ "Cache-Control": "no-store" });
      if (result.blocked)
        return finish(Response.json({
          ...result.data, ok: false, api_version: "1", locale,
          code: "LICENSE_SUSPENDED", error: "LICENSE_SUSPENDED",
          message: errorMessage(locale, "LICENSE_SUSPENDED"),
        }, { status: 402, headers }));
      if (result.cookie) headers.set("Set-Cookie", result.cookie);
      return finish(Response.json(
        { ok: true, api_version: "1", ...result.data, delivery },
        { headers },
      ));
    } catch (e) {
      return finish(failure(e, request, locale));
    }
  }
}
async function route(
  req: Request,
  url: URL,
  local: boolean,
  b: Body,
  s: KeyValues,
  env: Config & CoreConfig & SsoConfig,
  atomic: Atomic,
  locale: Language,
  recovery?: Recovery,
): Promise<Result | Later | Recheck | Response> {
  const path = url.pathname,
    method = req.method,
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
  const billing = normalizeBilling(s.get<Billing>("billing"));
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
        : t.status === "suspended" || t.status === "suspended_unpaid"
          ? t.status
          : l.status,
    );
    return {
      ...info,
      grace_until:
        info.expires_at &&
        ["solo", "team", "enterprise", "pro"].includes(l.plan) &&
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
    return { data: JSON.parse(invoke("capabilities", JSON.stringify({
      plans, products, migrations: version.capabilities,
    }))) };
  if (action === "GET /api/billing/catalog") return { data: catalog(billing) };
  const checkin = action === "POST /api/v1/licenses/checkin";
  if (checkin || action === "POST /api/licenses/verify") {
    if (checkin) check(b.license_key, "Invalid input");
    check(b.license_key || b.tenant_id, "Supply license_key or tenant_id");
    let l: License | undefined;
    if (b.license_key !== undefined) {
      const info = await verifyOffline(str(b.license_key), secret());
      // The HMAC authenticates the ID. A renewal can outlive the key's embedded expiry.
      if (info) l = s.get<License>("license:" + info.license_id);
      if (l?.license_key !== b.license_key) l = undefined;
    } else {
      const matches = licenses().filter((x) => x.tenant_id === b.tenant_id);
      l = matches.find((x) => summary(x).valid) ?? matches[0];
    }
    if (checkin) {
      check(l && (b.tenant_id === undefined || b.tenant_id === l.tenant_id), "Invalid input", 403);
      const { LICENSE_ED25519_PRIVATE_KEY: priv, LICENSE_ED25519_PUBLIC_KEY: pub } = env;
      check(priv && pub, "Internal error", 503);
      const info = summary(l);
      const hours = Number(env.LICENSE_OFFLINE_GRACE_HOURS ?? 72);
      check(Number.isSafeInteger(hours) && hours >= 0 && hours <= 8760, "Internal error", 503);
      const manifest: Manifest = {
        license_id: l.id,
        tenant_id: l.tenant_id,
        plan: l.plan,
        entitlements: l.entitlements,
        is_trial: info.is_trial,
        is_comped: info.is_comped,
        trial_days_remaining: info.trial_days_remaining,
        access: info.valid ? "active" : "suspended_unpaid",
        state: info.status === "suspended" ? "suspended_unpaid" : info.status,
        issuedAt: now(), nextCheckInAt: after(1), expires_at: l.expires_at,
        offlineGraceHours: hours, renewUrl: env.LICENSE_RENEW_URL || env.ADMIN_PUBLIC_URL || url.origin,
      };
      const signed = await signManifest(manifest, priv);
      check(await verifyManifest(signed, pub), "Internal error", 503);
      return { blocked: !info.valid, data: { ...manifest, signed } };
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
  const isInstaller = installerRoute.test(path);
  if (!redeem && !isSignup && !isInstaller) {
    const auth = env.CORE_SSO_URL
      ? await authorize(s, req, action)
      : await authenticate(s, req, action, b, !local);
    if (auth) {
      if ("recheck" in auth) return auth;
      if (method === "POST") audit();
      if (action === "GET /api/auth/session")
        return {
          data: {
            ...auth.data,
            sso_enabled: !!env.CORE_SSO_URL,
            sso_login_url: ssoPath + "login",
            locale,
          },
        };
      return auth;
    }
  }
  if (action === "GET /api/app-switcher") {
    const data = appSwitcher(tenants(), licenses(), env, url, Date.now());
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  }
  // Each operator sets their own theme, which is not Admin data. It works in safe mode too.
  if (action === "GET /api/profile/theme" || action === "PUT /api/profile/theme") {
    const session = env.CORE_SSO_URL ? await currentSession(s, req) : undefined;
    const value = method === "PUT" ? b.theme_preference ?? null : undefined;
    return { later: (run) => profileTheme(s, session, env, value, run) };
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
    return { later: () => trustRequest(req, b, env, locale) };
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  if (isInstaller)
    return installer({
      request: req, url, b, s, env, locale, ip, atomic, audit, secret,
      account(address) {
        const owner = tenants().find((t) => t.email === address);
        return owner && {
          tenant: owner,
          licenses: licenses().filter((l) => l.tenant_id === owner.id && summary(l).valid),
        };
      },
    });
  if (isSignup || /^\/api\/(?:v1\/)?admin\/(invites|waitlist)(?:\/|$)/.test(path))
    return signup(s, new URL(req.url), method, b, locale, audit, atomic, ip);
  if (action === "GET /api/admin/overview") {
    const rows = licenses()
      .map(summary)
      .filter((x) => x.valid);
    return {
      data: {
        active_tenants: tenants().filter(
          (t) => !["suspended", "suspended_unpaid", "revoked"].includes(t.status),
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
    action === "PUT /api/admin/billing/tiers" ||
    (match && ["POST", "PATCH", "DELETE"].includes(method))
  ) {
    let key = "policy";
    if (match) key = change(billing, match[1], match[2], method, b);
    else if (path.endsWith("/tiers")) {
      key = "tiers";
      billing.tiers = updateTiers(billing.tiers, b);
    } else billing.policy = updatePolicy(billing.policy, b);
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
    check(old?.status !== "suspended_unpaid", "LICENSE_SUSPENDED", 402);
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
    if (op === "status") {
      l.status =
        b.status === "restore"
          ? "active"
          : choice(b.status, ["active", "suspended", "suspended_unpaid", "revoked"] as const);
      if (l.status === "active" && b.expires_at !== undefined) {
        const expiry = date(b.expires_at);
        check(expiry && Date.parse(expiry) > Date.now(), "Invalid date");
        l.expires_at = expiry;
      }
    } else {
      check(summary(l).status !== "suspended_unpaid", "LICENSE_SUSPENDED", 402);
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
