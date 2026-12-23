import type { KeyValues } from "./adapters/storage.ts";
import type { Objects } from "./adapters/object-storage.ts";
import type { Config } from "./email.ts";
import { normalizeLanguage, type Language } from "./languages.ts";
import type { License, Tenant } from "./licensing.ts";
import { bytes, equal, random, token } from "./auth.ts";
import { translate } from "./i18n.ts";
import { check, choice, email, Failure, str, type Body } from "./input.ts";
import { products } from "./licensing.ts";
import { throttle, waitlisted } from "./signup.ts";

export const installerRoute = /^\/api\/v1\/installer\//;
// Everything the stack installer sets up. Admin itself is not a licensed product.
const apps = ["admin", ...products] as const;
const minute = 60000;
const interval = 5;
const attempts = 5;
type Device = {
  user_code: string;
  until: number;
  polled?: number;
  email?: string;
  declined?: boolean;
  challenge?: { email: string; hash: string; attempts: number; until: number };
};
type Access = { email: string; until: number };
type Release = {
  version: string;
  packages?: Record<string, { file: string; sha256: string }>;
  images?: Record<string, string>;
};
type Context = {
  request: Request;
  url: URL;
  b: Body;
  s: KeyValues;
  env: Config;
  locale: Language;
  ip: string;
  atomic: <T>(fn: () => T) => T;
  audit: (id: string, event: string) => void;
  secret: () => string;
  /** The tenant with this email and its valid licenses, newest first. */
  account: (email: string) => { tenant: Tenant; licenses: License[] } | undefined;
};
type Reply =
  | { data: { data: object }; notice?: [string, string, string, string] }
  | { later: () => Promise<Response> };

const hex = (data: ArrayBuffer) =>
  Array.from(new Uint8Array(data), (b) => b.toString(16).padStart(2, "0")).join("");
const digest = async (value: string) => hex(await crypto.subtle.digest("SHA-256", bytes(value)));
// The colon keeps this input apart from license bodies, which are base64url.
async function signature(secret: string, file: string, expires: number) {
  const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, bytes("installer-package:" + file + ":" + expires)));
}
const userCode = () => Array.from(random(8), (byte) => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[byte % 32])
  .join("").replace(/^.{4}/, "$&-");
const emailCode = () =>
  String(new DataView(random(4).buffer).getUint32(0) % 100000000).padStart(8, "0");

async function release(objects: Objects, target: "cloudflare" | "on-premise") {
  const stored = await objects.get("installer/release.json");
  try {
    const { version, packages, images }: Release = JSON.parse(new TextDecoder().decode(stored!));
    const complete = apps.every((id) => target === "cloudflare"
      ? /^[\w.-]+\.tgz$/.test(packages![id].file) && /^[0-9a-f]{64}$/.test(packages![id].sha256)
      : !!images![id] && /^[\w.\-/:@]+$/.test(images![id]));
    if (version && complete) return { version, packages, images };
  } catch {
    /* A missing or damaged description is reported like an incomplete one. */
  }
  throw new Failure("INSTALLER_RELEASE_UNAVAILABLE", 503);
}

/** Browser sign-in for blastoinc/stack-installer (RFC 8628), its license and its downloads. */
export async function installer(c: Context): Promise<Reply> {
  const { url, b, s, env, locale, atomic } = c;
  const { OBJECTS: objects, LICENSE_ED25519_PUBLIC_KEY: public_key } = env;
  // Only the Admin of Blasto Inc offers this. Customer installations lack one of these settings.
  check(env.EMAIL && env.EMAIL_FROM && objects && public_key && env.LICENSE_ED25519_PRIVATE_KEY,
    "INSTALLER_UNAVAILABLE", 404);
  const action = c.request.method + " " + url.pathname.replace("/api/v1/installer/", "");
  const origin = new URL(env.ADMIN_PUBLIC_URL || url.origin).origin;
  const now = Date.now();
  const limit = (bucket: string, count: number, minutes = 10) =>
    throttle(s, atomic, "installer-" + bucket, count, minutes);
  // Expiry sorts first so each new sign-in can reclaim stale records in bounded work.
  const expire = (until: number, ...keys: string[]) =>
    s.put("device-end:" + until + ":" + crypto.randomUUID(), keys);
  const pending = () => {
    const id = s.get<string>("device-code:" + str(b.user_code, 1, 20).toUpperCase());
    const device = id && s.get<Device>("device:" + id);
    check(id && device && device.until > now, "INSTALLER_LINK_INVALID", 410);
    return { id, device };
  };

  if (action === "POST device") {
    limit("start:" + c.ip, 20);
    choice(b.client, ["stack-installer"]);
    const device_code = token(), user_code = userCode();
    const id = await digest(device_code);
    const until = now + 15 * minute;
    atomic(() => {
      for (const [key, keys] of s.list<string[]>({ prefix: "device-end:", limit: 8 })) {
        if (Number(key.split(":")[1]) > now) break;
        for (const stale of keys) s.delete(stale);
        s.delete(key);
      }
      s.put("device:" + id, { user_code, until });
      s.put("device-code:" + user_code, id);
      expire(until, "device:" + id, "device-code:" + user_code);
    });
    return { data: { data: {
      device_code, user_code, expires_in: 15 * 60, interval,
      verification_uri: origin + "/device",
      verification_uri_complete: origin + "/device?code=" + user_code +
        "&lang=" + (normalizeLanguage(b.language) ?? locale),
    } } };
  }

  if (action === "POST device/token") {
    const key = "device:" + await digest(str(b.device_code, 1, 200));
    const device = s.get<Device>(key);
    check(device && device.until > now, "expired_token");
    // One second of tolerance, because the wait and the request do not take exactly as long each time.
    check(!device.polled || now - device.polled >= (interval - 1) * 1000, "slow_down");
    if (device.declined) {
      s.delete(key);
      throw new Failure("access_denied");
    }
    const address = device.email;
    if (!address) {
      s.put(key, { ...device, polled: now });
      throw new Failure("authorization_pending");
    }
    const access_token = token();
    const access = "device-access:" + await digest(access_token);
    const until = now + 120 * minute;
    atomic(() => {
      s.delete(key);
      s.put(access, { email: address, until });
      expire(until, access);
    });
    return { data: { data: { access_token, expires_in: 120 * 60, account: { email: address } } } };
  }

  if (action === "POST device/code") {
    limit("mail:" + c.ip, 10);
    const { id, device } = pending();
    const address = email(b.email);
    limit("email:" + address, 5, 60);
    const code = emailCode();
    s.put("device:" + id, {
      ...device,
      challenge: { email: address, hash: await digest(id + ":" + code), attempts: 0, until: now + 10 * minute },
    });
    // The answer never tells whether the address has an account.
    const known = c.account(address) || waitlisted(s, address).length;
    return {
      data: { data: { expires_in: 10 * 60 } },
      notice: known ? [address, translate(locale, "installer.mailSubject"),
        translate(locale, "installer.mailText", { code: code.replace(/^.{4}/, "$& ") }),
        translate(locale, "installer.mailRecord")] : undefined,
    };
  }

  if (action === "POST device/approve") {
    limit("approve:" + c.ip, 30);
    const { id, device } = pending();
    const { challenge } = device;
    const entered = await digest(id + ":" + str(b.code, 1, 40).replace(/\s/g, ""));
    const usable = challenge && challenge.until > now && challenge.attempts < attempts;
    if (usable) {
      challenge.attempts++;
      s.put("device:" + id, device);
    }
    check(usable && equal(bytes(entered), bytes(challenge.hash)), "INSTALLER_CODE_INVALID");
    atomic(() => {
      s.put("device:" + id, { user_code: device.user_code, until: device.until, email: challenge.email });
      s.delete("device-code:" + device.user_code);
      c.audit(c.account(challenge.email)?.tenant.id ?? "", "installer.approve");
    });
    return { data: { data: { approved: true } } };
  }

  if (action === "POST device/decline") {
    limit("approve:" + c.ip, 30);
    const { id, device } = pending();
    atomic(() => {
      s.put("device:" + id, { user_code: device.user_code, until: device.until, declined: true });
      s.delete("device-code:" + device.user_code);
    });
    return { data: { data: { approved: false } } };
  }

  if (action === "GET grant") {
    const supplied = c.request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
    const access = supplied && s.get<Access>("device-access:" + await digest(supplied));
    check(access && access.until > now, "Sign in required", 401);
    const target = choice(url.searchParams.get("target"), ["cloudflare", "on-premise"] as const);
    const licenses = c.account(access.email)?.licenses ?? [];
    if (!licenses.length) {
      const waiting = waitlisted(s, access.email).some(({ status }) => status === "pending");
      throw new Failure(waiting ? "access_pending" : "no_license", 403);
    }
    // Every app checks its own product, so a smaller plan would fail halfway through the install.
    const license = licenses.find(({ entitlements }) =>
      products.every((product) => entitlements.products.includes(product)));
    check(license, "plan_incomplete", 403);
    const secret = c.secret();
    return { later: async () => {
      const { version, packages, images } = await release(objects, target);
      const expires = Date.now() + 60 * minute;
      const link = async (id: string) => {
        const { file, sha256 } = packages![id];
        return [id, { sha256, url: origin + "/api/v1/installer/packages/" + file + "?expires=" + expires +
          "&signature=" + await signature(secret, file, expires) }] as const;
      };
      return Response.json({ ok: true, api_version: "1", data: {
        account: { email: access.email },
        license: { key: license.license_key, public_key, tenant_id: license.tenant_id, server: origin },
        release: { version, ...(target === "cloudflare"
          ? { packages: Object.fromEntries(await Promise.all(apps.map(link))) }
          : { images: Object.fromEntries(apps.map((id) => [id, images![id]])) }) },
      } }, { headers: { "Cache-Control": "no-store" } });
    } };
  }

  const file = action.match(/^GET packages\/([\w.-]+\.tgz)$/)?.[1];
  check(file, "Not found", 404);
  const expires = Number(url.searchParams.get("expires"));
  const expected = await signature(c.secret(), file, expires);
  check(expires > now && equal(bytes(expected), bytes(url.searchParams.get("signature") ?? "")),
    "INSTALLER_LINK_INVALID", 403);
  return { later: async () => {
    const key = "installer/" + file;
    const data = await (objects.open ? objects.open(key) : objects.get(key));
    check(data, "Not found", 404);
    return new Response(data, {
      headers: { "Content-Type": "application/gzip", "Cache-Control": "private, no-store" },
    });
  } };
}
