import { bytes } from "./auth.ts";
export const day = 86400000;
export const products = ["core", "vibe", "bots", "pulse", "command-center"] as const;
export type Product = (typeof products)[number];
export type Tenant = {
  id: string;
  name: string;
  email: string;
  company: string;
  status: "active" | "trial" | "comped" | "suspended" | "suspended_unpaid" | "revoked";
  notes: string;
  instance_urls: Partial<Record<Product, string>>;
  created_at: string;
  updated_at: string;
};
export const plans = [
  "free_comp",
  "trial",
  "solo",
  "pro",
  "team",
  "enterprise",
] as const;
export type Plan = (typeof plans)[number];
export function defaults(plan: Plan) {
  const scale = { free_comp: 1, trial: 5, solo: 1, pro: 5, team: 20, enterprise: 100 }[
    plan
  ];
  return {
    products: [...products],
    max_users: scale,
    max_workers: 2 * scale,
    max_bots: scale,
    max_projects: 5 * scale,
    storage_gb: 10 * scale,
    shared_spaces: scale > 1,
    ai_features: scale > 1 || plan === "solo",
  };
}
export type Entitlements = ReturnType<typeof defaults>;
export interface Payload {
  license_id: string;
  tenant_id: string;
  plan: Plan;
  entitlements: Entitlements;
  issued_at: string;
  expires_at: string | null;
}
export type License = Payload & {
  id: string;
  license_key: string;
  status: "active" | "suspended" | "suspended_unpaid" | "revoked";
};
export type Invite = Pick<Payload, "plan" | "expires_at" | "entitlements"> & {
  id: string;
  code: string;
  max_redemptions: number;
  redemptions_count: number;
  duration_days: number | null;
  active: boolean;
  notes: string;
  created_at: string;
};
export function encode(data: Uint8Array) {
  return btoa(String.fromCharCode(...data))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
export function decode(s: string) {
  return Uint8Array.from(
    atob(s.replaceAll("-", "+").replaceAll("_", "/")),
    (c) => c.charCodeAt(0),
  );
}
function key(secret: string) {
  if (!secret) throw Error("Missing signing secret");
  return crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}
export async function signLicense(payload: Payload, secret: string) {
  const body = encode(bytes(JSON.stringify(payload)));
  return (
    "BLASTO-" +
    body +
    "." +
    encode(
      new Uint8Array(
        await crypto.subtle.sign("HMAC", await key(secret), bytes(body)),
      ),
    )
  );
}
export function describe(
  p: Payload,
  status: License["status"] = "active",
  now = Date.now(),
) {
  const remaining = p.expires_at ? Date.parse(p.expires_at) - now : Infinity;
  const effective =
    status === "active" && !(remaining > 0) ? "expired" : status;
  return {
    ok: true,
    api_version: "1",
    valid: effective === "active",
    status: effective,
    plan: p.plan,
    is_comped: p.plan === "free_comp",
    is_trial: p.plan === "trial",
    trial_days_remaining:
      p.plan === "trial" ? Math.max(0, Math.ceil(remaining / day)) : null,
    expires_at: p.expires_at,
    entitlements: p.entitlements,
    grace_until: null,
    tenant_id: p.tenant_id,
    license_id: p.license_id,
  } as const;
}
export async function verifyOffline(
  value: string,
  secret: string,
  now = Date.now(),
) {
  try {
    const match = /^BLASTO-([\w-]+)\.([\w-]+)$/.exec(value);
    if (!match) return null;
    const [, body, sig] = match,
      signature = decode(sig);
    if (
      encode(signature) !== sig ||
      !(await crypto.subtle.verify(
        "HMAC",
        await key(secret),
        signature,
        bytes(body),
      ))
    )
      return null;
    return describe(
      JSON.parse(new TextDecoder().decode(decode(body))),
      "active",
      now,
    );
  } catch {
    return null;
  }
}
import {
  check,
  choice,
  bool,
  list,
  num,
  object,
  str,
  email,
  type Body,
} from "./input.ts";
export function limits(plan: Plan, input: unknown) {
  const e = { ...defaults(plan), ...object(input ?? {}) };
  e.products = list(e.products).map((x) => choice(x, products));
  check(e.products.length, "Select products");
  return {
    products: e.products,
    max_users: num(e.max_users),
    max_workers: num(e.max_workers),
    max_bots: num(e.max_bots),
    max_projects: num(e.max_projects),
    storage_gb: num(e.storage_gb),
    shared_spaces: bool(e.shared_spaces),
    ai_features: bool(e.ai_features),
  };
}
export function tenant(input: Body, old?: Tenant): Tenant {
  const b = { ...old, ...input },
    now = new Date().toISOString();
  const instance_urls: Tenant["instance_urls"] = {};
  for (const [k, v] of Object.entries(object(b.instance_urls ?? {}))) {
    const url = str(v);
    check(validUrl(url) && /^https?:\/\//.test(url), "Invalid instance URL");
    instance_urls[choice(k, products)] = url;
  }
  const address = email(b.email);
  return {
    id: old?.id ?? crypto.randomUUID(),
    name: str(b.name ?? "") || address,
    email: address,
    company: str(b.company ?? ""),
    notes: str(b.notes ?? ""),
    instance_urls,
    status: choice(b.status ?? "active", [
      "active",
      "trial",
      "comped",
      "suspended",
      "suspended_unpaid",
      "revoked",
    ] as const),
    created_at: old?.created_at ?? now,
    updated_at: now,
  };
}
export async function issue(p: Payload, secret: string): Promise<License> {
  const payload: Payload = {
    license_id: p.license_id,
    tenant_id: p.tenant_id,
    plan: p.plan,
    entitlements: p.entitlements,
    issued_at: p.issued_at,
    expires_at: p.expires_at,
  };
  return {
    ...payload,
    id: p.license_id,
    status: "active",
    license_key: await signLicense(payload, secret),
  };
}
function validUrl(value: string) {
  try {
    return !!new URL(value).hostname;
  } catch {
    return false;
  }
}

export type Manifest = {
  access: "active" | "suspended_unpaid";
  is_trial: boolean;
  is_comped: boolean;
  trial_days_remaining: number | null;
  plan: Plan;
  entitlements: Entitlements;
  license_id: string;
  tenant_id: string;
  state: "active" | "grace" | "suspended_unpaid" | "expired" | "revoked";
  issuedAt: string;
  nextCheckInAt: string;
  expires_at: string | null;
  offlineGraceHours: number;
  renewUrl: string;
};
export async function signManifest(manifest: Manifest, privateKey: string) {
  const signing = await crypto.subtle.importKey("pkcs8", decode(privateKey), "Ed25519", false, ["sign"]);
  const body = encode(bytes(JSON.stringify(manifest)));
  const signature = await crypto.subtle.sign("Ed25519", signing, bytes(body));
  return body + "." + encode(new Uint8Array(signature));
}
export async function verifyManifest(token: string, publicKey: string): Promise<Manifest | null> {
  try {
    const match = /^([\w-]+)\.([\w-]+)$/.exec(token);
    if (!match) return null;
    const verification = await crypto.subtle.importKey("spki", decode(publicKey), "Ed25519", false, ["verify"]);
    const sig = decode(match[2]);
    if (encode(sig) !== match[2] ||
        !await crypto.subtle.verify("Ed25519", verification, sig, bytes(match[1]))) return null;
    return JSON.parse(new TextDecoder().decode(decode(match[1])));
  } catch {
    return null;
  }
}

// Only evaluate a verified manifest bound to the expected tenant and license.
export function accessState(m: Manifest, now = Date.now()) {
  const due = Date.parse(m.nextCheckInAt);
  if (m.access !== "active" || (m.state !== "active" && m.state !== "grace") ||
      !(Date.parse(m.issuedAt) <= now + 300_000) ||
      !(m.expires_at === null || now < Date.parse(m.expires_at)) ||
      !(now < due + m.offlineGraceHours * 3600000)) return "suspended_unpaid";
  return now < due ? m.state : "grace";
}
