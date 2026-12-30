import { invoices } from "./invoices.ts";
import { invoke } from "./blasto-runtime.ts";
import { appSwitcher } from "./app-switcher.ts";
import type { KeyValues } from "./adapters/storage.ts";
import { alerts, restore, signup, type Entry, type SignupRoute } from "./signup.ts";
import { bindMachine, freePremium, grantForLicense, syncGrant, syncTenantGrants, withFreeCaps, type Sql } from "./free-premium.ts";
import { installer } from "./installer.ts";
import { call, flag, read, recall, rule } from "./rules.ts";
import { version, type Recovery } from "./migrations.ts";
import {
  DEFAULT_LANGUAGE,
  negotiatedLanguage,
  normalizeLanguage,
  type Language,
} from "./languages.ts";
import { translate, errorMessage } from "./i18n.ts";
import { formatDate, formatDateTime, timestampOptions } from "./datetime.ts";
import { authenticate, equal, token } from "./auth.ts";
import {
  authorize,
  currentSession,
  handleBackchannelLogout,
  handleCallback,
  logout,
  openPage,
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
  licensePolicy,
  issue,
  licenseStates,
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
  availability,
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
import { turnstileAction, verifyTurnstile } from "./turnstile.ts";
import {
  Failure,
  bool,
  check,
  choice,
  date,
  declaredSize,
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
export function failure(e: unknown, request: Request, locale: Language) {
  const envelope = flag("route.versioned", new URL(request.url).pathname)
    ? version
    : { api_version: "1" };
  const error = e instanceof Failure ? e.message : "Internal error";
  return Response.json(
    {
      ok: false,
      ...envelope,
      error,
      ...(error === "LICENSE_SUSPENDED" || error === "machine_already_claimed" ? { code: error } : {}),
      message: errorMessage(
        locale,
        error,
        e instanceof Failure && e.next
          ? { date: formatDate(e.next, locale, "long") }
          : {},
      ),
      ...(e instanceof Failure && e.next ? { next_transfer_at: new Date(e.next).toISOString() } : {}),
      locale,
    },
    {
      status: e instanceof Failure ? e.status : 500,
      headers: {
        "Cache-Control": recall("delivery.cache", "api", false),
        ...(e instanceof Failure && e.retryAfter && { "Retry-After": String(e.retryAfter) }),
      },
    },
  );
}
// Lets allowed websites read the answers of the public signup routes, including errors.
export function signupCors(request: Request, response: Response, env: Config) {
  const route = call("route.signup", new URL(request.url).pathname);
  if (!route || route === "redeem") return response;
  const origin = request.headers.get("Origin");
  response.headers.append("Vary", "Origin");
  if (origin && flag("request.signupOrigin", origin, env.ALLOWED_ORIGINS ?? "")) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    response.headers.set("Access-Control-Allow-Headers", "Content-Type");
  }
  return response;
}
type WaitUntil = (task: Promise<void>) => void;
function background(task: Promise<unknown>, waitUntil?: WaitUntil) {
  const settled = task.then(() => {}, () => {});
  waitUntil?.(settled);
}
type Alert = [key: string, message: [subject: string, text: string]];
const unsentAlerts = (s: KeyValues): Alert[] =>
  [...s.list<Alert[1]>({ prefix: alerts, limit: Number(recall("limit.alerts")) })];
// Keeps two requests from sending the same alert at once.
const sending = new Set<string>();
// Delivery waits outside the gate. Its record goes back through it to be committed.
const gated = (s: KeyValues, run: Run) => ({
  put: (key: string, value: unknown) => run(async () => s.put(key, value)),
});
function sendAlerts(unsent: Alert[], s: KeyValues, env: Config, run: Run, waitUntil?: WaitUntil) {
  for (const [key, message] of unsent) if (!sending.has(key)) {
    sending.add(key);
    background(deliver(env, gated(s, run), env.WAITLIST_ALERT_EMAIL || "hello@blasto.dev", ...message)
      .then(() => run(async () => {
        s.delete(key);
        return unsentAlerts(s);
      })).finally(() => sending.delete(key))
      // One list holds only a few alerts, so go on until none are left.
      .then((rest) => sendAlerts(rest, s, env, run, waitUntil)), waitUntil);
  }
}
/** Saves signups that were held while the database was unavailable, then sends their alerts. */
export async function acceptHeld(
  entries: Entry[], s: KeyValues, env: Config, run: Run, atomic: Atomic, recovery?: Recovery, waitUntil?: WaitUntil,
) {
  const unsent = await run(async () => {
    await recovery?.boot();
    rule("request.safe", !!recovery?.safe, "POST");
    atomic(() => entries.forEach((entry) => restore(s, entry)));
    return unsentAlerts(s);
  });
  sendAlerts(unsent, s, env, run, waitUntil);
}
// Native requests use ADMIN_PUBLIC_URL, so also check the incoming Host.
const loopback = (host: string) => flag("request.loopback", host);
function localOrigin(origin: string) {
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") &&
      url.origin === origin && loopback(url.host);
  } catch {
    return false;
  }
}

export async function handle(
  request: Request,
  s: KeyValues,
  env: Config & SsoConfig = {},
  run: Run = (fn) => fn(),
  atomic: Atomic = (fn) => fn(),
  recovery?: Recovery,
  waitUntil?: WaitUntil,
  sql?: Sql,
) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  const signupPath = call("route.signup", path);
  const redeemInvite = signupPath === "redeem";
  const freePath = call("route.free", path);
  const origin = request.headers.get("Origin");
  const local = env.BLASTO_LOCAL_MODE === "true" && localOrigin(url.origin) &&
    loopback(request.headers.get("host") ?? url.host);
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
  return signupCors(request, response, env);

  async function dispatch() {
    let locale = negotiatedLanguage(request) ?? DEFAULT_LANGUAGE;
    try {
      let b: Body = {};
      const action = method + " " + path;
      if (env.CORE_SSO_URL) {
        if (action === "GET /")
          return finish(await openPage(request, s, env, !local, run));
        if (action === "GET " + ssoPath + "login")
          return finish(await startLogin(request, env, !local));
        if (action === "GET " + ssoPath + "callback")
          return finish(await handleCallback(request, s, env, !local, run));
        // Core signs this form post, so it has no session and is not JSON.
        if (action === "POST " + ssoPath + "backchannel-logout")
          return finish(await handleBackchannelLogout(request, s, env, run));
      }
      if (freePath || method !== "GET") {
        if (freePath) {
          const secret = env.BLASTO_FREE_SERVICE_SECRET ?? "";
          rule("free.serviceReady", !!secret.trim(), !!(env.MACHINE_PEPPER ?? "").trim(), !!sql);
          const supplied = request.headers.get("X-Blasto-Service-Secret") ||
            call("auth.bearer", request.headers.get("Authorization") ?? "");
          const digest = async (value: string) => new Uint8Array(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
          );
          const [actual, expected] = await Promise.all([digest(supplied), digest(secret)]);
          rule("free.service", equal(actual, expected),
            origin !== null || request.headers.has("Sec-Fetch-Mode"));
        }
      }
      if (method !== "GET") {
        if (redeemInvite) {
          const secret = env.BLASTO_INVITE_SERVICE_SECRET ?? "";
          rule("auth.serviceReady", !!secret.trim());
          const supplied = request.headers.get("X-Blasto-Service-Secret") ||
            call("auth.bearer", request.headers.get("Authorization") ?? "");
          const digest = async (value: string) => new Uint8Array(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
          );
          const [actual, expected] = await Promise.all([digest(supplied), digest(secret)]);
          rule("auth.service", equal(actual, expected),
            origin !== null || request.headers.has("Sec-Fetch-Mode"));
        }
        rule("request.write", !!signupPath || !origin || origin === url.origin || cors, declaredSize(request));
        const raw = await request.text();
        if (raw) {
          rule("request.body", request.headers.get("content-type") ?? "", raw.length);
          try {
            b = object(JSON.parse(raw));
          } catch {
            throw new Failure("Invalid JSON");
          }
        }
      }
      locale = normalizeLanguage(b.locale) ?? locale;
      const challenge = turnstileAction(action);
      if (challenge)
        await verifyTurnstile(
          b["cf-turnstile-response"],
          env,
          request.headers.get("CF-Connecting-IP") || "unknown",
          challenge,
          url.hostname,
        );
      if (env.CORE_SSO_URL && action === "POST /api/auth/login")
        return finish(await passwordLogin(b.username, b.password, s, env, !local, run));
      if (env.CORE_SSO_URL && action === "POST /api/auth/logout")
        return finish(await logout(request, s, env, !local, run, waitUntil));
      let unsent: Alert[] = [];
      const work = () => run(async () => {
        try {
          await recovery?.boot(
            method === "POST" &&
              url.pathname === "/api/migrations/run" &&
              b.dry_run === true,
          );
          const answer = await route(
            request,
            url,
            local,
            b,
            s,
            env,
            atomic,
            locale,
            recovery,
            sql,
          );
          unsent = env.HOLDING ? [] : unsentAlerts(s);
          return answer;
        } catch (e) {
          return failure(e, request, locale);
        }
      });
      let result = await work();
      if (!(result instanceof Response) && "recheck" in result) {
        await validateSession(s, result.recheck, env, run);
        result = await work();
      }
      const outbox = gated(s, run);
      // Any request also sends the alerts that an interrupted one left behind.
      sendAlerts(unsent, s, env, run, waitUntil);
      if (result instanceof Response) return finish(result);
      check(!("recheck" in result), "SSO_UNAVAILABLE", 503);
      if ("later" in result) return finish(await result.later(run));
      if (result.notice) background(deliver(env, outbox, ...result.notice), waitUntil);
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
  env: Config & SsoConfig,
  atomic: Atomic,
  locale: Language,
  recovery?: Recovery,
  sql?: Sql,
): Promise<Result | Later | Recheck | Response> {
  const path = url.pathname,
    method = req.method,
    action = method + " " + path;
  const to = read<SignupRoute & { open: boolean }>("route.resolve", method, path);
  const { operation, group, id } = to;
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
  function summaries(rows: License[]) {
    const status = new Map<string, string>();
    for (const { tenant_id } of rows)
      if (!status.has(tenant_id)) status.set(tenant_id, s.get<Tenant>("tenant:" + tenant_id)?.status ?? "");
    return licenseStates(rows.map((l) => [l, status.get(l.tenant_id)!])).map((state, i) => {
      const l = rows[i];
      return {
        ...describe(l, state),
        grace_until: state.grace
          ? after(billing.policy.payment_offline_grace_days, Date.parse(l.expires_at!))
          : null,
      };
    });
  }
  const summary = (l: License) => summaries([l])[0];
  function overview(owners: Tenant[], grants: License[]) {
    const valid = summaries(grants).filter((x) => x.valid);
    return {
      active_tenants: owners.filter((t) => recall("license.tenantActive", t.status) === "true").length,
      active_trials: valid.filter((x) => x.is_trial).length,
      comped_licenses: valid.filter((x) => x.is_comped).length,
      expiring_soon: valid.filter((x) => x.expires_at && Date.parse(x.expires_at) <= Date.now() + 7 * day).length,
      total_licenses: grants.length,
      active_codes: availability(all<Invite>("code")).filter(Boolean).length,
      active_deals: availability(billing.deals).filter(Boolean).length,
    };
  }
  function licenseRows(rows: License[]) {
    const states = summaries(rows);
    return rows.map((l, i) => ({ ...l, ...states[i], license_status: l.status }));
  }
  /** The lists of the first page, read once in the gate pass that confirmed the session. */
  function opening() {
    try {
      const owners = tenants(), grants = licenses();
      return { dashboard: { overview: overview(owners, grants), tenants: owners, licenses: licenseRows(grants) } };
    } catch {
      // A damaged record must not hide the session. The page then asks for each list and shows the error.
      return {};
    }
  }
  if (operation === "health" && recovery)
    return { data: recovery.health() };
  if (operation === "capabilities")
    return { data: JSON.parse(invoke("capabilities", JSON.stringify({
      plans, products, migrations: version.capabilities,
    }))) };
  if (operation === "catalog") return { data: catalog(billing) };
  async function byKey(key: string) {
    const info = await verifyOffline(key, secret());
    // The HMAC authenticates the ID. A renewal can outlive the key's embedded expiry.
    const l = info ? s.get<License>("license:" + info.license_id) : undefined;
    return l?.license_key === key ? l : undefined;
  }
  const checkin = operation === "checkin";
  if (checkin || operation === "verify") {
    if (checkin) check(b.license_key, "Invalid input");
    check(b.license_key || b.tenant_id, "Supply license_key or tenant_id");
    let l: License | undefined;
    if (b.license_key !== undefined) {
      l = await byKey(str(b.license_key));
    } else {
      const matches = licenses().filter((x) => x.tenant_id === b.tenant_id);
      l = matches[Math.max(0, summaries(matches).findIndex((x) => x.valid))];
    }
    if (checkin) {
      check(l && (b.tenant_id === undefined || b.tenant_id === l.tenant_id), "Invalid input", 403);
      const { LICENSE_ED25519_PRIVATE_KEY: priv, LICENSE_ED25519_PUBLIC_KEY: pub } = env;
      check(priv && pub, "Internal error", 503);
      const [info] = licenseStates([[l, s.get<Tenant>("tenant:" + l.tenant_id)?.status ?? ""]]);
      const hours = Number(env.LICENSE_OFFLINE_GRACE_HOURS ?? 72);
      rule("license.offline", Number.isSafeInteger(hours), hours);
      if (flag("free.checkin", l.plan, typeof b.machine_hash === "string" ? b.machine_hash : "")) {
        rule("free.serviceReady", true, !!(env.MACHINE_PEPPER ?? "").trim(), !!sql);
        await bindMachine(sql!, env.MACHINE_PEPPER!, grantForLicense(sql, l.id, s), str(b.machine_hash, 1, 256), Date.now(), atomic, s);
      }
      const manifest: Manifest = {
        license_id: l.id,
        tenant_id: l.tenant_id,
        plan: l.plan,
        entitlements: withFreeCaps(l) as Manifest["entitlements"],
        ...licensePolicy(info),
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
  const redeem = operation === "redeem";
  // Health needs a session where this server cannot report recovery status.
  const key = env.BLASTO_ADMIN_API_KEY ?? "";
  const encoder = new TextEncoder();
  const service = operation === "invoice.sync" && flag("invoice.service", operation, !!key.trim(),
    equal(encoder.encode(key), encoder.encode(call("auth.bearer", req.headers.get("Authorization") ?? ""))));
  if ((!to.open || operation === "health") && !service) {
    const auth = env.CORE_SSO_URL
      ? await authorize(s, req, action)
      : await authenticate(s, req, action, b, !local);
    if (auth) {
      if ("recheck" in auth) return auth;
      if (method === "POST") audit();
      if (action === "GET /api/auth/session")
        return {
          data: {
            ...(flag("auth.opening", auth.data.authenticated === true, url.searchParams.get("view") ?? "") && opening()),
            ...auth.data,
            sso_enabled: !!env.CORE_SSO_URL,
            sso_login_url: ssoPath + "login",
            locale,
          },
        };
      return auth;
    }
  }
  if (operation === "switcher") {
    const data = appSwitcher(tenants(), licenses(), env, url, Date.now());
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  }
  // Each operator sets their own theme, which is not Admin data. It works in safe mode too.
  if (operation === "theme") {
    const session = env.CORE_SSO_URL ? await currentSession(s, req) : undefined;
    const value = method === "PUT" ? b.theme_preference ?? null : undefined;
    return { later: (run) => profileTheme(s, session, env, value, run) };
  }
  const recovered = await recovery?.route(action, b);
  if (recovered) return { data: recovered };
  rule("request.safe", !!recovery?.safe, method);
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  if (operation === "installer")
    return installer({
      request: req, url, b, s, env, locale, ip, atomic, audit, secret,
      account(address) {
        const owner = tenants().find((t) => t.email === address);
        if (!owner) return;
        const owned = licenses().filter((l) => l.tenant_id === owner.id);
        const states = summaries(owned);
        return { tenant: owner, licenses: owned.filter((_, i) => states[i].valid) };
      },
      async licensed(key) {
        const l = await byKey(key);
        return l && summaries([l])[0].valid ? l : undefined;
      },
    });
  if (operation === "signup" || group === "invites" || group === "waitlist")
    return signup(s, url, method, to, b, locale, audit, atomic, ip);
  if (operation === "free.grant" || operation === "free.machine" || operation === "free.status")
    return freePremium(operation, b, url.searchParams, s, sql, env.MACHINE_PEPPER ?? "", secret, atomic, audit);
  if (operation === "overview") return { data: overview(tenants(), licenses()) };
  if (operation === "audit")
    return { data: { audit: all("audit", 500) } };
  if (operation === "outbox")
    return { data: { outbox: all("outbox", 500) } };
  if (operation.startsWith("invoice."))
    return invoices(s, operation, id, b, url.searchParams, atomic, audit);
  if (operation === "billing")
    return { data: catalog(billing, true) };
  if (operation === "billing.quote")
    return { data: quote(billing, b) };
  if (["billing.policy", "billing.tiers", "billing.change"].includes(operation)) {
    let key = operation.slice("billing.".length);
    if (key === "change") key = change(billing, group, id || undefined, method, b);
    else if (key === "tiers") billing.tiers = updateTiers(billing.tiers, b);
    else billing.policy = updatePolicy(billing.policy, b);
    atomic(() => {
      s.put("billing", billing);
      audit(key);
    });
    return { data: { ...catalog(billing, true), id: key } };
  }
  if (operation === "tenants.list") return { data: { tenants: tenants() } };
  if (operation === "licenses.list") return { data: { licenses: licenseRows(licenses()) } };
  if (operation === "codes.list") {
    const rows = all<Invite>("code"), open = availability(rows);
    return { data: { codes: rows.map((x, i) => ({ ...x, available: open[i] })) } };
  }
  if (["tenants.create", "tenants.update", "tenants.delete"].includes(operation)) {
    const old = id ? s.get<Tenant>("tenant:" + id) : undefined;
    check(!id || old, "Unknown tenant", 404);
    if (operation === "tenants.delete") {
      atomic(() => {
        for (const l of licenses())
          if (l.tenant_id === id) s.delete("license:" + l.id);
        s.delete("tenant:" + id);
        syncTenantGrants(sql, s, id!);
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
      if (id) syncTenantGrants(sql, s, id);
      audit(t.id);
    });
    return { data: { tenant: t } };
  }
  if (operation === "codes.delete") {
    check(s.delete("code:" + id), "Unknown code", 404);
    audit(id);
    return { data: {} };
  }
  if (operation === "codes.create") {
    const plan = choice(b.plan, plans);
    rule("free.ownerPlan", plan);
    const recipient = b.email ? email(b.email) : null;
    check(!b.send_email || recipient, "Recipient email required");
    const code = call("license.code", plan, token());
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
        recipient && b.send_email === true
          ? [recipient, translate(locale, "mailInvite"), code]
          : undefined,
    };
  }
  if (redeem || operation === "licenses.create") {
    const code = redeem ? str(b.code, 1).toUpperCase() : "";
    const invite = redeem
      ? all<Invite>("code").find((x) => x.code === code)
      : undefined;
    check(
      !redeem || (invite && available(invite)),
      "Invalid, expired or exhausted invite",
    );
    const plan = invite?.plan ?? choice(b.plan, plans);
    if (!redeem) rule("free.ownerPlan", plan);
    const address = !redeem && b.tenant_id ? null : email(b.email);
    const old = address
      ? tenants().find((t) => t.email === address)
      : s.get<Tenant>("tenant:" + str(b.tenant_id));
    check(old || address, "Unknown tenant", 404);
    rule("license.tenant", old?.status ?? "");
    const status = call("license.tenantStatus", old?.status ?? "", plan);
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
            status,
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
  if (operation === "licenses.status" || operation === "licenses.extend") {
    const l = s.get<License>("license:" + id);
    check(l, "Unknown license", 404);
    const t = s.get<Tenant>("tenant:" + l.tenant_id);
    check(t, "Unknown tenant", 404);
    let mail: Result["mail"];
    if (operation === "licenses.status") {
      l.status =
        b.status === "restore"
          ? "active"
          : choice(b.status, ["active", "suspended", "suspended_unpaid", "revoked"] as const);
      const expiry = typeof b.expires_at === "string" ? Date.parse(b.expires_at.trim()) : NaN;
      const action = call("license.renewal", l.status, b.expires_at !== undefined,
        Number.isFinite(expiry), expiry, Date.now());
      check(action !== "invalid", "Invalid date");
      if (action === "update_expiry_only") l.expires_at = date(b.expires_at);
    } else {
      rule("license.extend", summary(l).status, l.plan, l.status);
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
      if (operation === "licenses.status")
        syncGrant(sql, s, sql ? grantForLicense(sql, id) : undefined);
      audit(id, operation === "licenses.status" ? "license." + l.status : "license.extend");
    });
    return { data: { license: { ...l, ...summary(l) } }, mail };
  }
  throw new Failure("Not found", 404);
}
