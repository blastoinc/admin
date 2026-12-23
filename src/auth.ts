import type { KeyValues } from "./adapters/storage.ts";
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
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function newSecret() {
  return Array.from(random(), (b) => alphabet[b & 31]).join("");
}
export async function totp(secret: string, time = Date.now()) {
  const bits = Array.from(secret, (c) =>
    alphabet.indexOf(c).toString(2).padStart(5, "0"),
  ).join("");
  const raw = Uint8Array.from(bits.match(/.{8}/g)!, (b) => parseInt(b, 2));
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
  return String(
    (new DataView(mac.buffer).getUint32(mac[19] & 15) & 0x7fffffff) % 1000000,
  ).padStart(6, "0");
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
export function sessionCookie(id: string, secure: boolean) {
  return (
    "blasto_session=" +
    id +
    "; HttpOnly; Path=/; SameSite=Lax; Max-Age=" +
    (id ? 43200 : 0) +
    (secure ? "; Secure" : "")
  );
}
import { check, str, type Body } from "./input.ts";
/** Counts a password attempt. Returns its bucket to clear after success, or nothing over the limit. */
export function attempt(store: KeyValues) {
  const bucket = "attempt:" + (Math.floor(Date.now() / 60000) % 2);
  const attempts = store.get<{ until: number; count: number }>(bucket);
  const count = attempts && attempts.until > Date.now() ? attempts.count : 0;
  if (count >= 10) return;
  store.put(bucket, { until: Date.now() + 60000, count: count + 1 });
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
  const id = request.headers
    .get("cookie")
    ?.match(/(?:^|;\s*)blasto_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  const session = id
    ? store.get<{ generation: string; until: number }>("session:" + id)
    : undefined;
  const authenticated = !!(
    session &&
    owner &&
    session.generation === owner.generation &&
    session.until > Date.now()
  );
  function login(user: Owner) {
    const sid = token();
    for (const [k, s] of store.list<{ until: number }>({ prefix: "session:" }))
      if (s.until <= Date.now() || k === "session:" + id) store.delete(k);
    store.put("session:" + sid, {
      generation: user.generation,
      until: Date.now() + 43200000,
    });
    return {
      cookie: sessionCookie(sid, secure),
      data: { authenticated: true, totp_enabled: !!user.secret },
    };
  }
  if (path === "GET /api/auth/session")
    return {
      data: {
        authenticated,
        setup_required: !owner,
        totp_enabled: !!owner?.secret,
      },
    };
  if (path === "POST /api/auth/setup") {
    check(!owner, "Already configured", 409);
    const username = str(b.username, 1, 80),
      salt = token();
    check(
      typeof b.password === "string" &&
        b.password.length >= 12 &&
        b.password.length <= 256,
      "Use 12\u2013256 password characters",
    );
    const user = {
      username,
      salt,
      hash: await passwordHash(b.password, salt),
      generation: token(),
    };
    store.put("owner", user);
    return login(user);
  }
  if (path === "POST /api/auth/login") {
    check(owner, "Setup required", 409);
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
  check(authenticated && owner, "Sign in required", 401);
  if (path === "POST /api/auth/logout") {
    store.delete("session:" + id);
    return {
      cookie: sessionCookie("", secure),
      data: { authenticated: false },
    };
  }
  if (path === "POST /api/auth/totp/setup") {
    check(!owner.secret, "Already enabled");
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
