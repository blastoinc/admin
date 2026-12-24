import type { KeyValues } from "./adapters/storage.ts";
import { check, password, str, type Body } from "./input.ts";
import { call, flag, read, rule } from "./rules.ts";
export const bytes = (s: string) => new TextEncoder().encode(s);
export function random(n = 32) {
  return crypto.getRandomValues(new Uint8Array(n));
}
export function token() {
  return Array.from(random(), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function passwordHash(password: string, salt: string) {
  const k = await crypto.subtle.importKey(
    "raw",
    bytes(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        iterations: 100000,
        salt: bytes(salt),
      },
      k,
      256,
    ),
  );
}
export function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
export function newSecret() {
  return call("auth.code", "totp", ...random());
}
export async function totp(secret: string, time = Date.now()) {
  const raw = Uint8Array.from(read<number[]>("auth.secretBytes", secret));
  const key = await crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const counter = new DataView(new ArrayBuffer(8));
  counter.setBigUint64(0, BigInt(Math.floor(time / 30000)));
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
  return call("auth.totp", ...mac);
}
export async function verifyTotp(secret: string, code: string) {
  for (const offset of [0, -30000, 30000])
    if (equal(bytes(await totp(secret, Date.now() + offset)), bytes(code)))
      return true;
  return false;
}
export interface Owner {
  username: string;
  salt: string;
  hash: Uint8Array;
  secret?: string;
  pending?: string;
  generation: string;
}
// Seconds. The session record and its cookie end together.
const lifetime = () => Number(call("auth.sessionLifetime"));
export function sessionCookie(id: string, secure: boolean) {
  return call("auth.setCookie", "blasto_session", id, lifetime(), secure);
}
/** Counts a password attempt. Returns its bucket to clear after success, or nothing over the limit. */
export function attempt(store: KeyValues) {
  const now = Date.now();
  const bucket = call("limit.bucket", now);
  const last = store.get<{ until: number; count: number }>(bucket);
  const count = Number(call("limit.attempt", last?.until ?? 0, last?.count ?? 0, now));
  if (!count) return;
  store.put(bucket, { until: now + Number(call("limit.attemptLifetime")), count });
  return bucket;
}
export async function authenticate(
  store: KeyValues,
  request: Request,
  path: string,
  b: Body,
  secure = true,
) {
  const owner = store.get<Owner>("owner");
  const id = call("auth.sessionId", request.headers.get("cookie") ?? "");
  const session = id
    ? store.get<{ generation: string; until: number }>("session:" + id)
    : undefined;
  const authenticated = flag("auth.valid", !!session && !!owner,
    session?.generation === owner?.generation, session?.until ?? 0, Date.now());
  function login(user: Owner) {
    const sid = token();
    for (const [k, s] of store.list<{ until: number }>({ prefix: "session:" }))
      if (s.until <= Date.now() || k === "session:" + id) store.delete(k);
    store.put("session:" + sid, {
      generation: user.generation,
      until: Date.now() + lifetime() * 1000,
    });
    return {
      cookie: sessionCookie(sid, secure),
      data: { authenticated: true, totp_enabled: !!user.secret },
    };
  }
  rule("auth.gate", path, !!owner, authenticated, !!owner?.secret);
  if (path === "GET /api/auth/session")
    return {
      data: {
        authenticated,
        setup_required: !owner,
        totp_enabled: !!owner?.secret,
      },
    };
  if (path === "POST /api/auth/setup") {
    const username = str(b.username, 1, 80),
      salt = token();
    const user = {
      username,
      salt,
      hash: await passwordHash(password(b.password), salt),
      generation: token(),
    };
    store.put("owner", user);
    return login(user);
  }
  if (!owner) return; // The gate refused every route below without one.
  if (path === "POST /api/auth/login") {
    const bucket = attempt(store);
    check(bucket, "Retry next minute", 429);
    check(
      typeof b.password === "string" &&
        b.password.length <= 256 &&
        equal(
          await passwordHash(b.password, owner.salt),
          // JSON-backed stores return the bytes as a plain object with index keys.
          Uint8Array.from(Object.values(owner.hash)),
        ) &&
        owner.username === b.username &&
        (!owner.secret ||
          (await verifyTotp(owner.secret, str(b.totp ?? b.code ?? "")))),
      "Invalid credentials",
      401,
    );
    store.delete(bucket);
    return login(owner);
  }
  if (path === "POST /api/auth/logout") {
    store.delete("session:" + id);
    return {
      cookie: sessionCookie("", secure),
      data: { authenticated: false },
    };
  }
  if (path === "POST /api/auth/totp/setup") {
    owner.pending = newSecret();
    store.put("owner", owner);
    return {
      data: {
        secret: owner.pending,
        uri:
          "otpauth://totp/Blasto:" +
          encodeURIComponent(owner.username) +
          "?secret=" +
          owner.pending +
          "&issuer=Blasto",
      },
    };
  }
  if (
    path === "POST /api/auth/totp/enable" ||
    path === "POST /api/auth/totp/disable"
  ) {
    const enable = path.endsWith("/enable"),
      secret = enable ? owner.pending : owner.secret;
    check(
      secret && (await verifyTotp(secret, str(b.code))),
      "Invalid verification code",
    );
    owner.secret = enable ? secret : undefined;
    delete owner.pending;
    owner.generation = token();
    store.put("owner", owner);
    return login(owner);
  }
}
