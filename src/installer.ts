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
import { call, flag, rule } from "./rules.ts";

// Everything the stack installer sets up, chosen in blasto/installer.blasto.
const parts = () => call("installer.parts").split(",");
// Seconds, chosen in blasto/installer.blasto.
const seconds = (kind: "device" | "email" | "access" | "link") => Number(call("installer.lifetime", kind));
type Target = "cloudflare" | "on-premise";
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
  /** The release as Blasto Inc signed it. The installer checks it, Admin only passes it on. */
  signed?: { statement: string; signature: string };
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
  /** The license with this key while it and its tenant are valid. */
  licensed: (key: string) => Promise<License | undefined>;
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

async function release(objects: Objects, target: Target) {
  const stored = await objects.get("installer/release.json");
  try {
    const { version, packages, images, signed }: Release = JSON.parse(new TextDecoder().decode(stored!));
    rule("installer.release", target, version || "", ...parts().flatMap((id) => target === "cloudflare"
      ? [packages![id].file, packages![id].sha256] : [images![id]]));
    return { version, packages, images, signed };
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
  rule("installer.ready", !!env.EMAIL, !!env.EMAIL_FROM, !!objects, !!public_key, !!env.LICENSE_ED25519_PRIVATE_KEY);
  check(objects && public_key, "INSTALLER_UNAVAILABLE", 404);
  const action = c.request.method + " " + url.pathname.replace("/api/v1/installer/", "");
  const origin = new URL(env.ADMIN_PUBLIC_URL || url.origin).origin;
  const now = Date.now();
  const limit = (name: string, subject: string) => throttle(s, atomic, "installer-" + name, subject);
  // Expiry sorts first so each new sign-in can reclaim stale records in bounded work.
  const expire = (until: number, ...keys: string[]) =>
    s.put("device-end:" + until + ":" + crypto.randomUUID(), keys);
  const pending = () => {
    const id = s.get<string>("device-code:" + str(b.user_code, 1, 20).toUpperCase());
    const device = id && s.get<Device>("device:" + id);
    rule("installer.pending", !!device, device ? device.until : 0, now);
    check(id && device, "INSTALLER_LINK_INVALID", 410);
    return { id, device };
  };

  const covers = ({ entitlements }: License) =>
    products.every((product) => entitlements.products.includes(product));
  /** The parts of the current release for one target, with links that work for an hour. */
  async function offer(target: Target, secret: string) {
    const { version, packages, images, signed } = await release(objects!, target);
    const expires = Date.now() + seconds("link") * 1000;
    const link = async (id: string) => {
      const { file, sha256 } = packages![id];
      return [id, { sha256, url: origin + "/api/v1/installer/packages/" + file + "?expires=" + expires +
        "&signature=" + await signature(secret, file, expires) }] as const;
    };
    return { version, ...(signed && { signed: { statement: signed.statement, signature: signed.signature } }),
      ...(target === "cloudflare" ? { packages: Object.fromEntries(await Promise.all(parts().map(link))) }
        : { images: Object.fromEntries(parts().map((id) => [id, images![id]])) }) };
  }
  const answer = (data: object) =>
    Response.json({ ok: true, api_version: "1", data }, { headers: { "Cache-Control": "no-store" } });

  if (action === "POST device") {
    limit("start", c.ip);
    choice(b.client, ["stack-installer"]);
    const device_code = token(), user_code = call("auth.code", "device", ...random(8));
    const id = await digest(device_code);
    const expires_in = seconds("device"), until = now + expires_in * 1000;
    atomic(() => {
      for (const [key, keys] of s.list<string[]>({ prefix: "device-end:", limit: 8 })) {
        if (!flag("limit.ended", key, now)) break;
        for (const stale of keys) s.delete(stale);
        s.delete(key);
      }
      s.put("device:" + id, { user_code, until });
      s.put("device-code:" + user_code, id);
      expire(until, "device:" + id, "device-code:" + user_code);
    });
    return { data: { data: {
      device_code, user_code, expires_in, interval: Number(call("installer.interval")),
      verification_uri: origin + "/device",
      verification_uri_complete: origin + "/device?code=" + user_code +
        "&lang=" + (normalizeLanguage(b.language) ?? locale),
    } } };
  }

  if (action === "POST device/token") {
    const key = "device:" + await digest(str(b.device_code, 1, 200));
    const device = s.get<Device>(key);
    const address = device?.email;
    try {
      rule("installer.poll", !!device, device?.until ?? 0, device?.polled ?? 0, now, !!device?.declined, !!address);
    } catch (error) {
      const answer = error instanceof Failure ? error.message : "";
      if (answer === "access_denied") s.delete(key);
      if (answer === "authorization_pending") s.put(key, { ...device, polled: now });
      throw error;
    }
    check(address, "authorization_pending");
    const access_token = token();
    const access = "device-access:" + await digest(access_token);
    const expires_in = seconds("access"), until = now + expires_in * 1000;
    atomic(() => {
      s.delete(key);
      s.put(access, { email: address, until });
      expire(until, access);
    });
    return { data: { data: { access_token, expires_in, account: { email: address } } } };
  }

  if (action === "POST device/code") {
    limit("mail", c.ip);
    const { id, device } = pending();
    const address = email(b.email);
    limit("email", address);
    const code = call("auth.code", "email", ...random(4)), expires_in = seconds("email");
    s.put("device:" + id, {
      ...device,
      challenge: { email: address, hash: await digest(id + ":" + code), attempts: 0, until: now + expires_in * 1000 },
    });
    // The answer never tells whether the address has an account.
    const known = c.account(address) || waitlisted(s, address).length;
    return {
      data: { data: { expires_in } },
      notice: known ? [address, translate(locale, "installer.mailSubject"),
        translate(locale, "installer.mailText", { code: code.replace(/^.{4}/, "$& ") }),
        translate(locale, "installer.mailRecord")] : undefined,
    };
  }

  if (action === "POST device/approve") {
    limit("approve", c.ip);
    const { id, device } = pending();
    const { challenge } = device;
    const entered = await digest(id + ":" + str(b.code, 1, 40).replace(/\s/g, ""));
    const usable = flag("installer.challenge", !!challenge, challenge?.until ?? 0, challenge?.attempts ?? 0, now);
    if (challenge && usable) {
      challenge.attempts++;
      s.put("device:" + id, device);
    }
    check(challenge && usable && equal(bytes(entered), bytes(challenge.hash)), "INSTALLER_CODE_INVALID");
    atomic(() => {
      s.put("device:" + id, { user_code: device.user_code, until: device.until, email: challenge.email });
      s.delete("device-code:" + device.user_code);
      c.audit(c.account(challenge.email)?.tenant.id ?? "", "installer.approve");
    });
    return { data: { data: { approved: true } } };
  }

  if (action === "POST device/decline") {
    limit("approve", c.ip);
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
    // Every app checks its own product, so a smaller plan would fail halfway through the install.
    const license = licenses.find(covers);
    const waiting = !licenses.length && waitlisted(s, access.email).some(({ status }) => status === "pending");
    rule("installer.grant", licenses.length > 0, waiting, !!license);
    check(license, "plan_incomplete", 403);
    const secret = c.secret();
    return { later: async () => answer({
      account: { email: access.email },
      license: { key: license.license_key, public_key, tenant_id: license.tenant_id, server: origin },
      release: await offer(target, secret),
    }) };
  }

  // An installed copy asks for the current release with its own license, without a browser.
  if (action === "POST updates") {
    limit("update", c.ip);
    const [target, key] = [b.target, b.license_key].map((v) => typeof v === "string" ? v.trim() : "");
    rule("installer.update", target, key);
    const license = await c.licensed(key);
    rule("installer.grant", !!license, false, !!license && covers(license));
    const secret = c.secret();
    return { later: async () => answer({ release: await offer(target as Target, secret) }) };
  }

  const file = call("installer.file", action);
  check(file, "Not found", 404);
  const expires = Number(url.searchParams.get("expires"));
  const expected = await signature(c.secret(), file, expires);
  rule("installer.link", expires, now, equal(bytes(expected), bytes(url.searchParams.get("signature") ?? "")));
  return { later: async () => {
    const key = "installer/" + file;
    const data = await (objects.open ? objects.open(key) : objects.get(key));
    check(data, "Not found", 404);
    return new Response(data, {
      headers: { "Content-Type": "application/gzip", "Cache-Control": "private, no-store" },
    });
  } };
}
