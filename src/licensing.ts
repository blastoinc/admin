import { bytes } from "./auth.ts";
import { call, encoded, flag, millis, read } from "./rules.ts";
import { invoke } from "./blasto-runtime.ts";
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
  "free",
  "free_comp",
  "trial",
  "solo",
  "pro",
  "team",
  "enterprise",
] as const;
export type Plan = (typeof plans)[number];
export type Entitlements = {
  products: Product[];
  max_users: number;
  max_workers: number;
  max_bots: number;
  max_projects: number;
  storage_gb: number;
  shared_spaces: boolean;
  ai_features: boolean;
};
export const defaults = (plan: Plan) => read<Entitlements>("license.entitlements", plan, ...products);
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
type TrialMetadata = {
  is_trial: boolean;
  is_comped: boolean;
  trial_days_remaining: number | null;
};

type LicenseState = Pick<TrialMetadata, "is_trial" | "is_comped"> & { status: License["status"] | "expired"; valid: boolean; trial_days: number; grace: boolean };
/** Evaluates licenses with the status of their tenant, which is empty when the tenant is gone. */
export function licenseStates(
  rows: (readonly [license: Pick<License, "plan" | "status" | "expires_at">, tenant: string])[],
  now = Date.now(),
) {
  const states: LicenseState[] = [];
  for (let i = 0; i < rows.length; i += 500)
    states.push(...JSON.parse(invoke("license.states", encoded(rows.slice(i, i + 500).map(([l, tenant]) => ({
      plan: l.plan ?? "", status: l.status ?? "", tenant_status: tenant,
      expiring: !!l.expires_at, expires: millis(l.expires_at), now,
    }))))));
  return states;
}
export function licensePolicy(state: LicenseState) {
  return read<TrialMetadata & Pick<Manifest, "access" | "state">>(
    "license.manifest", state.status, state.is_trial, state.is_comped, state.trial_days,
  );
}
export function fallbackFree(plan: Plan | string | undefined, status: string) {
  return flag("license.fallback", plan ?? "", status);
}
export function effectiveEntitlements(
  plan: Plan | string | undefined,
  status: string,
  entitlements: Entitlements,
) {
  return fallbackFree(plan, status) ? defaults("free") : entitlements;
}
export function describe(p: Payload, state: LicenseState) {
  const fallback = fallbackFree(p.plan, state.status);
  return {
    ok: true,
    api_version: "1",
    valid: state.valid,
    status: state.status,
    plan: fallback ? "free" : p.plan,
    is_comped: state.is_comped,
    is_trial: state.is_trial,
    trial_days_remaining: state.trial_days < 0 ? null : state.trial_days,
    expires_at: p.expires_at,
    entitlements: effectiveEntitlements(p.plan, state.status, p.entitlements),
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
    const payload: Payload = JSON.parse(new TextDecoder().decode(decode(body)));
    return describe(payload, licenseStates([[{ ...payload, status: "active" }, "active"]], now)[0]);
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

export type Manifest = TrialMetadata & {
  access: "active" | "suspended_unpaid";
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
  const due = Date.parse(m.nextCheckInAt), issued = Date.parse(m.issuedAt);
  const expires = m.expires_at === null ? 0 : Date.parse(m.expires_at);
  const validTimes = [due, issued, expires, m.offlineGraceHours, now].every(Number.isSafeInteger);
  return call("license.access", m.access, m.state, issued, m.expires_at !== null, expires, due,
    m.offlineGraceHours, now, validTimes) as "active" | "grace" | "suspended_unpaid";
}
