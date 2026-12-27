// Optional sign-in through Blasto Core. Active only when CORE_SSO_URL is set.
// Calls to Core stay outside the storage gate. Work passed to `run` must not throw, because an
// error that escapes the gate resets the Durable Object.
import type { KeyValues } from "./adapters/storage.ts";
import { attempt, bytes, equal, sessionCookie, token } from "./auth.ts";
import { check, declaredSize, Failure, type Body } from "./input.ts";
import { errorMessage, translate } from "./i18n.ts";
import { DEFAULT_LANGUAGE, negotiatedLanguage } from "./languages.ts";
import { decode, encode } from "./licensing.ts";
import { checksum } from "./migrations.ts";
import { call as command, flag, rule } from "./rules.ts";
import { switcherApps } from "./app-switcher.ts";
import { blastoUiScript } from "./blasto-ui.ts";
import { authErrorStyles, pageStart, scriptSource, themeScriptSource, uiStrings } from "./page-shell.ts";
import { renderTopbar, topbarScript } from "./topbar.ts";

export interface SsoConfig {
  CORE_SSO_URL?: string;
  CORE_SSO_CLIENT_ID?: string;
  CORE_SSO_CLIENT_SECRET?: string;
  CORE?: Fetcher;
  COMMAND_CENTER_URL?: string;
  CORE_URL?: string;
  BLASTO_CORE_URL?: string;
  VIBE_URL?: string;
  PULSE_URL?: string;
  BOTS_URL?: string;
  ADMIN_PUBLIC_URL?: string;
  BLASTO_LOCAL_MODE?: string;
}
export type Run = <T>(fn: () => Promise<T>) => Promise<T>;
type Theme = "system" | "light" | "dark";
type User = {
  sub: string;
  username: string | null;
  email: string | null;
  role: string | null;
  permissions: string[];
  theme_preference?: Theme;
};
type Session = User & { core_sid: string; until: number; checked_at: number };
export type CoreSession = Session & { key: string };
type Jwk = JsonWebKey & { kid?: string };

export const ssoPath = "/api/auth/sso/";
const stateName = "blasto_sso_state";
const holdName = "blasto_sso_hold";
const logoutEvent = "http://schemas.openid.net/event/backchannel-logout";
const operatorRequired = command("sso.operatorRequired");
// Milliseconds. Matches the session cookie, whose lifetime comes from Blasto in seconds.
const lifetime = () => Number(command("auth.sessionLifetime")) * 1000;
const noStore = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
const direct: Run = (fn) => fn();

const text = (value: unknown) =>
  typeof value === "string" && value && value.length <= 256 ? value : null;
const clientId = (env: SsoConfig) => env.CORE_SSO_CLIENT_ID || "admin";
const cookie = (request: Request, name: string) =>
  command("auth.cookie", request.headers.get("cookie") ?? "", name);
const stateCookie = (value: string, secure: boolean) =>
  command("auth.setCookie", stateName, value, Number(command("auth.ssoStateLifetime")), secure);
/** Sets or clears the short cooldown between silent checks. Blasto decides which step does what. */
function applyHold(response: Response, step: string, secure: boolean) {
  const change = command("sso.hold", step);
  if (change === "keep") return;
  response.headers.append("Set-Cookie", command(
    "auth.setCookie", holdName, change === "set" ? "1" : "", Number(command("sso.holdLifetime")), secure,
  ));
}
const held = (request: Request) => !!cookie(request, holdName);
const themeOf = (value: unknown) =>
  (typeof value === "string" && command("sso.theme", value) as Theme) || undefined;
const publicUser = ({ sub, username, email, role, permissions, theme_preference }: User): User =>
  ({ sub, username, email, role, permissions, ...(theme_preference && { theme_preference }) });
const revokedKey = (sid: string) => "revoked_sid:" + sid;

function coreUrl(env: SsoConfig) {
  let url: URL | undefined;
  try {
    url = new URL(env.CORE_SSO_URL!.trim());
  } catch {
    /* Reported below. A bad setting must not fall back to local sign-in. */
  }
  const issuer = url && command("sso.issuer", url.protocol, url.hostname, url.origin, url.pathname);
  check(issuer, "SSO_UNAVAILABLE", 503);
  return issuer;
}
const logoutUrl = (env: SsoConfig, origin: string) =>
  coreUrl(env) + "/logout?post_logout_redirect_uri=" + encodeURIComponent(origin + "/");

function reply(data: object, cookie?: string) {
  return Response.json(
    { ok: true, api_version: "1", ...data },
    { headers: { ...noStore, ...(cookie && { "Set-Cookie": cookie }) } },
  );
}
function audit(store: KeyValues, action: string, id: string) {
  const created_at = new Date().toISOString();
  store.put("audit:" + created_at + crypto.randomUUID(), { created_at, action, id });
}

async function send(env: SsoConfig, path: string, init: RequestInit) {
  const url = coreUrl(env) + path;
  init = { redirect: "manual", signal: AbortSignal.timeout(8000), ...init };
  try {
    const response = await (env.CORE ? env.CORE.fetch(new Request(url, init)) : fetch(url, init));
    const data: Body = (await response.json<Body>().catch(() => null)) ?? {};
    return { ok: response.ok, status: response.status, data };
  } catch {
    throw new Failure("SSO_UNAVAILABLE", 503);
  }
}
/** A request to Core. Passing fields makes it an authenticated form POST. */
const call = (env: SsoConfig, path: string, fields?: Record<string, string>) =>
  send(env, path, fields ? {
    method: "POST",
    body: new URLSearchParams({
      client_id: clientId(env),
      ...(env.CORE_SSO_CLIENT_SECRET && { client_secret: env.CORE_SSO_CLIENT_SECRET }),
      ...fields,
    }),
  } : {});

let jwks: { url: string; keys: Jwk[]; at: number } | undefined;
async function signingKey(env: SsoConfig, kid: unknown) {
  const url = coreUrl(env);
  const find = () => jwks?.url === url
    ? jwks.keys.find((key) => key.kid === kid && key.kty === "RSA")
    : undefined;
  const age = jwks?.url === url ? Date.now() - jwks.at : Infinity;
  if (flag("sso.keysStale", age, !!find())) {
    const { ok, data } = await call(env, "/.well-known/jwks.json");
    check(ok && Array.isArray(data.keys), "SSO_UNAVAILABLE", 503);
    jwks = { url, keys: data.keys as Jwk[], at: Date.now() };
  }
  const key = find();
  check(key, "SSO_FAILED");
  return key;
}
async function verifyToken(env: SsoConfig, value: unknown, type: "JWT" | "logout+jwt") {
  try {
    check(typeof value === "string");
    const parts = value.split(".");
    check(parts.length === 3);
    const [header, claims] = parts.slice(0, 2)
      .map((part) => JSON.parse(new TextDecoder().decode(decode(part))) as Body);
    check(typeof claims.exp === "number" && typeof claims.iat === "number");
    check(header.typ === undefined || (header.typ && typeof header.typ === "string"));
    check(flag("sso.claims", header.alg === "RS256" ? "RS256" : "", "crit" in header, header.typ ?? "", type,
      claims.iss === coreUrl(env), [claims.aud].flat().includes(clientId(env)),
      claims.exp * 1000, claims.iat * 1000, Date.now()));
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey(
      "jwk", await signingKey(env, header.kid), algorithm, false, ["verify"],
    );
    check(await crypto.subtle.verify(
      algorithm, key, decode(parts[2]), bytes(parts[0] + "." + parts[1]),
    ));
    return claims;
  } catch (error) {
    if (error instanceof Failure && error.status === 503) throw error;
    throw new Failure("SSO_FAILED");
  }
}

/** Who the Core session belongs to, or null once it has ended. */
async function introspect(env: SsoConfig, sid: string, sub: string) {
  const { ok, data } = await call(env, "/introspect", { token: sid, app: "admin" });
  check(ok && typeof data.active === "boolean", "SSO_UNAVAILABLE", 503);
  if (!data.active || (data.sub !== undefined && data.sub !== sub)) return null;
  const permissions = Array.isArray(data.permissions)
    ? data.permissions.filter((item): item is string => typeof item === "string")
    : [];
  const user: User = {
    sub,
    username: text(data.username),
    email: text(data.email),
    role: text(data.app_role) ?? text(data.core_role),
    permissions,
    theme_preference: themeOf(data.theme_preference),
  };
  const operator = flag("sso.operator", text(data.core_role) ?? "", text(data.app_role) ?? "",
    // Only Admin permissions count here. Core may send many others.
    ...permissions.filter((item) => item.startsWith("admin:")).slice(0, 1000));
  return { user, operator };
}

async function exchange(env: SsoConfig, fields: Record<string, string>, refused: string) {
  const { ok, status, data } = await call(env, "/token", fields);
  rule("sso.exchange", status, text(data.error) ?? "", ok, refused);
  return data;
}
/** Starts a local session tied to the Core session behind these tokens. Operators only. */
async function signIn(tokens: Body, store: KeyValues, env: SsoConfig, run: Run, nonce?: string) {
  const claims = await verifyToken(env, tokens.id_token, "JWT");
  const sid = text(claims.sid), sub = text(claims.sub);
  check(sid && sub && (nonce === undefined || claims.nonce === nonce), "SSO_FAILED");
  const found = await introspect(env, sid, sub);
  check(found, "SSO_FAILED", 401);
  rule("sso.admit", found.operator);
  const { user } = found;
  const id = token();
  const key = "session:" + await checksum(id);
  const saved = await run(async () => {
    // Core may have ended the session while Admin was waiting.
    if (store.get(revokedKey(sid))) return false;
    const now = Date.now();
    for (const [old, { until }] of store.list<{ until: number }>({ prefix: "session:" }))
      if (until <= now) store.delete(old);
    const session: Session = { core_sid: sid, ...user, until: now + lifetime(), checked_at: now };
    store.put(key, session);
    audit(store, "POST /api/auth/login", user.username ?? sub);
    return true;
  });
  check(saved, "SSO_FAILED", 401);
  return { id, user };
}

export async function startLogin(request: Request, env: SsoConfig, secure = true, silent = false) {
  const auto = silent || flag("sso.autoLogin", new URL(request.url).searchParams.get("auto") ?? "");
  const [oldState, oldNonce, oldVerifier, oldMark = ""] = cookie(request, stateName).split(".");
  const [state, nonce, verifier] = oldVerifier && flag("sso.reuse", auto, oldMark)
    ? [oldState, oldNonce, oldVerifier]
    : [token(), token(), token()];
  const challenge = await crypto.subtle.digest("SHA-256", bytes(verifier));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId(env),
    redirect_uri: new URL(request.url).origin + ssoPath + "callback",
    scope: "openid profile email",
    state,
    nonce,
    code_challenge: encode(new Uint8Array(challenge)),
    code_challenge_method: "S256",
  });
  const prompt = command("sso.prompt", auto);
  if (prompt) query.set("prompt", prompt);
  const mark = command("sso.autoMark", auto);
  const headers = new Headers({
    ...noStore,
    Location: coreUrl(env) + "/authorize?" + query,
  });
  headers.append("Set-Cookie", stateCookie(
    [state, nonce, verifier, ...(mark ? [mark] : [])].join("."), secure,
  ));
  const response = new Response(null, { status: 302, headers });
  applyHold(response, auto ? "silent_start" : "manual_start", secure);
  return response;
}

/** Signed-in browsers load the app. Others start one silent Core check, unless one just found nobody signed in. */
export async function openPage(
  request: Request, store: KeyValues, env: SsoConfig, secure = true, run: Run = direct,
) {
  const session = await run(() => currentSession(store, request));
  if (!flag("sso.auto", !!session, held(request)))
    return new Response(null, { status: 204, headers: noStore });
  return startLogin(request, env, secure, true);
}

export async function handleCallback(
  request: Request, store: KeyValues, env: SsoConfig, secure = true, run = direct,
) {
  const { origin, searchParams: query } = new URL(request.url);
  let response: Response;
  let outcome = "failed";
  try {
    const [state, nonce, verifier = "", mark = ""] = cookie(request, stateName).split(".");
    const error = query.get("error") ?? "", code = query.get("code") ?? "";
    const matches = !!state && !!verifier && equal(bytes(state), bytes(query.get("state") ?? ""));
    const auto = mark === command("sso.autoMark", true);
    const signedIn = !!(await run(() => currentSession(store, request)));
    const step = command("sso.step", matches, auto, error, signedIn);
    response = new Response(null, { status: 302, headers: { ...noStore, Location: "/" } });
    if (step === "continue") {
      rule("sso.callback", matches, error, !!error, !!code);
      const tokens = await exchange(env, {
        grant_type: "authorization_code",
        code,
        redirect_uri: origin + ssoPath + "callback",
        code_verifier: verifier,
      }, "SSO_FAILED");
      const { id } = await signIn(tokens, store, env, run, nonce);
      response.headers.append("Set-Cookie", sessionCookie(id, secure));
      outcome = "signed_in";
    } else {
      outcome = step;
    }
  } catch (error) {
    response = await problem(request, env, origin, error);
  }
  response.headers.append("Set-Cookie", stateCookie("", secure));
  applyHold(response, outcome, secure);
  return response;
}
async function problem(request: Request, env: SsoConfig, origin: string, error: unknown) {
  const { message, status } = error instanceof Failure ? error : new Failure("Internal error", 500);
  const lang = negotiatedLanguage(request) ?? DEFAULT_LANGUAGE;
  // Core would sign the same account in again, so offer to leave it.
  const [href, label] = message === operatorRequired
    ? [logoutUrl(env, origin), translate(lang, "ssoSwitch")]
    : [ssoPath + "login", translate(lang, "ssoRetry")];
  const apps = switcherApps(env, new URL(request.url));
  const strings = JSON.stringify(uiStrings(lang)).replaceAll("<", "\\u003c");
  const uiScript = "\n" + blastoUiScript;
  const barScript = "\nBlastoUI.setStrings(" + strings + ");" + topbarScript(apps);
  const body = `${pageStart(lang, "Blasto Admin", '<meta name="robots" content="noindex">', true)}
<style>
${authErrorStyles}</style></head><body>
${renderTopbar(lang, apps)}
<main class="blasto-signin"><section class="blasto-signin-card"><h1>${translate(lang, "login")}</h1><div class="auth-error" role="alert" aria-live="assertive" tabindex="-1"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M12 2 1 21h22L12 2zm1 14h-2v2h2v-2zm0-8h-2v6h2V8z"/></svg><div><strong>${translate(lang, "loginFailed")}</strong><p class="auth-error-text">${errorMessage(lang, message)}</p></div></div><a class="btn btn-primary" href="${href}">${label}</a></section></main>
<script data-blasto-ui>${uiScript}</script>
<script>${barScript}</script></body></html>`;
  return new Response(body, {
    status,
    headers: {
      ...noStore,
      "Content-Language": lang,
      "Content-Type": "text/html;charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; img-src 'self'; script-src " +
        [await themeScriptSource(), await scriptSource(uiScript), await scriptSource(barScript)].join(" ") +
        "; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    },
  });
}

export async function passwordLogin(
  username: unknown, password: unknown, store: KeyValues, env: SsoConfig, secure = true, run = direct,
) {
  const bucket = await run(async () => attempt(store));
  check(bucket, "Retry next minute", 429);
  check(
    typeof username === "string" && username && typeof password === "string" &&
      password && password.length <= 1024,
    "Invalid credentials",
    401,
  );
  const tokens = await exchange(
    env,
    { grant_type: "password", username, password, scope: "openid profile email" },
    "Invalid credentials",
  );
  const { id, user } = await signIn(tokens, store, env, run);
  await run(async () => store.delete(bucket));
  const response = reply({ authenticated: true, totp_enabled: false, user }, sessionCookie(id, secure));
  applyHold(response, "signed_in", secure);
  return response;
}

/** The unexpired local session of this browser, without asking Core. */
export async function currentSession(
  store: KeyValues, request: Request,
): Promise<CoreSession | undefined> {
  const id = cookie(request, "blasto_session");
  if (!id) return;
  const key = "session:" + await checksum(id);
  const session = store.get<Session>(key);
  if (!session || sessionState(store, session) === "none") return;
  return { ...session, key };
}
/** none, valid, or recheck when Core has to confirm the session again. */
const sessionState = (store: KeyValues, { core_sid, until, checked_at }: Session) =>
  command("sso.session", !!core_sid, !!core_sid && !!store.get(revokedKey(core_sid)),
    until, checked_at, Date.now());
/** Confirms with Core, at most every 15 seconds, that the session and permission still hold. */
export async function validateSession(
  store: KeyValues, session: CoreSession, env: SsoConfig, run = direct,
) {
  const { key, core_sid, sub } = session;
  const ended = () => !!store.get(revokedKey(core_sid));
  const state = await run(async () => sessionState(store, session));
  if (state === "valid") return true;
  // An outage throws and keeps the session, so nobody gets in and nobody is signed out.
  const found = state === "none" ? null : await introspect(env, core_sid, sub);
  return run(async () => {
    const saved = store.get<Session>(key);
    if (!saved) return false;
    if (!found?.operator || ended()) {
      store.delete(key);
      return false;
    }
    store.put(key, { ...saved, ...found.user, checked_at: Date.now() });
    return true;
  });
}
/**
 * Reads or saves the theme on the Core profile of this operator. Local accounts have no Core profile,
 * and an older or unreachable Core must not break the page, so both report synced: false and the
 * browser keeps its own copy.
 */
export async function profileTheme(
  store: KeyValues, session: CoreSession | undefined, env: SsoConfig, value: unknown, run = direct,
) {
  const theme = themeOf(value);
  check(value === undefined || theme, "Expected system, light, dark");
  const { ok, data } = session
    ? await send(env, "/api/profile/theme", {
        method: theme ? "PUT" : "GET",
        headers: {
          Authorization: "Bearer " + session.core_sid,
          ...(theme && { "Content-Type": "application/json" }),
        },
        ...(theme && { body: JSON.stringify({ theme_preference: theme }) }),
      }).catch(() => ({ ok: false, data: {} as Body }))
    : { ok: false, data: {} as Body };
  const saved = theme ?? themeOf(data.theme_preference);
  const synced = ok && data.ok !== false && !!saved;
  if (session && synced)
    await run(async () => {
      // The next page load reads the session, which is only confirmed with Core every 15 seconds.
      const current = store.get<Session>(session.key);
      if (current) store.put(session.key, { ...current, theme_preference: saved });
    });
  return reply({ theme_preference: saved ?? null, synced });
}
/** Replaces `authenticate` inside the gate. `recheck` asks the caller to validate, then try again. */
export async function authorize(store: KeyValues, request: Request, action: string) {
  const session = await currentSession(store, request);
  if (session && sessionState(store, session) === "recheck") return { recheck: session };
  if (action === "GET /api/auth/session") {
    return {
      data: {
        authenticated: !!session,
        setup_required: false,
        totp_enabled: false,
        sso_auto: flag("sso.auto", !!session, held(request)),
        ...(session && { user: publicUser(session) }),
      },
    };
  }
  rule("sso.gate", action, !!session);
}

export async function handleBackchannelLogout(
  request: Request, store: KeyValues, env: SsoConfig, run = direct,
) {
  rule("request.size", declaredSize(request));
  const raw = await request.text();
  rule("request.size", raw.length);
  let logoutToken: unknown;
  if (request.headers.get("content-type")?.startsWith("application/json")) {
    try {
      logoutToken = JSON.parse(raw)?.logout_token;
    } catch {
      throw new Failure("Invalid JSON");
    }
  } else logoutToken = new URLSearchParams(raw).get("logout_token");
  const { sid: value, events, nonce } = await verifyToken(env, logoutToken, "logout+jwt");
  const sid = text(value);
  check(
    sid && nonce === undefined && events && typeof events === "object" &&
      Object.hasOwn(events, logoutEvent),
    "SSO_FAILED",
  );
  await run(async () => {
    const now = Date.now();
    for (const [key, { until }] of store.list<{ until: number }>({ prefix: "revoked_sid:" }))
      if (until <= now) store.delete(key);
    // Every local session of this Core session has expired by then.
    store.put(revokedKey(sid), { until: now + lifetime() });
    for (const [key, session] of store.list<Session>({ prefix: "session:" }))
      if (session.core_sid === sid) store.delete(key);
  });
  return reply({});
}

export async function revokeAndLogout(
  store: KeyValues, session: CoreSession | undefined, env: SsoConfig, origin: string,
  run = direct, waitUntil?: (task: Promise<void>) => void,
) {
  if (session) {
    await run(async () => {
      store.delete(session.key);
      audit(store, "POST /api/auth/logout", session.username ?? session.sub);
    });
    // Core can answer with a back-channel logout. Waiting here would block it on the Node server.
    const task = call(env, "/revoke", { token: session.core_sid }).then(() => {}, () => {});
    waitUntil?.(task);
  }
  return { logout_url: logoutUrl(env, origin) };
}
export async function logout(
  request: Request, store: KeyValues, env: SsoConfig, secure = true,
  run = direct, waitUntil?: (task: Promise<void>) => void,
) {
  const session = await run(() => currentSession(store, request));
  const { origin } = new URL(request.url);
  const result = await revokeAndLogout(store, session, env, origin, run, waitUntil);
  return reply({ authenticated: false, ...result }, sessionCookie("", secure));
}
