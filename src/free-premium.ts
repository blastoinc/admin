import type { KeyValues } from "./adapters/storage.ts";
import { bytes } from "./auth.ts";
import { check, email, Failure, str, type Body } from "./input.ts";
import {
  defaults,
  issue,
  products,
  tenant,
  type License,
  type Tenant,
} from "./licensing.ts";
import { call, flag, read, rule } from "./rules.ts";

export type Sql = {
  exec<T extends Record<string, SqlStorageValue>>(
    sql: string,
    ...args: SqlStorageValue[]
  ): { toArray(): T[] };
};

export type Grant = {
  id: string;
  tenant_id: string;
  license_id: string;
  email_hash: string;
  phone_hash: string | null;
  machine_hash: string | null;
  last_machine_transfer_at: number | null;
  ip_hash: string;
  asn: number;
  gate: string;
  status: "active" | "revoked" | "upgraded";
  created_at: number;
  updated_at: number;
};

type Machine = {
  machine_hash: string;
  grant_id: string;
  tenant_id: string;
  first_seen_at: number;
  last_seen_at: number;
};

const hex = (data: ArrayBuffer) =>
  Array.from(new Uint8Array(data), (x) => x.toString(16).padStart(2, "0")).join("");

export async function pepperMachine(pepper: string, clientHash: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, bytes(clientHash)));
}

function query<T extends Record<string, SqlStorageValue>>(sql: Sql, text: string, ...args: SqlStorageValue[]) {
  return sql.exec<T>(text, ...args).toArray();
}

function grantBy(sql: Sql, field: "email_hash" | "phone_hash" | "tenant_id" | "license_id" | "id", value: string) {
  return query<Grant>(sql, `SELECT * FROM free_premium_grants WHERE ${field}=?`, value)[0];
}

function machineRow(sql: Sql, hash: string) {
  return query<Machine>(sql, "SELECT * FROM free_premium_machines WHERE machine_hash=?", hash)[0];
}

function velocity(sql: Sql, key: string, now: number) {
  query(sql, "DELETE FROM free_premium_velocity WHERE expires_at<=?", now);
  return Number(query<{ count: number }>(sql, "SELECT count FROM free_premium_velocity WHERE bucket_key=?", key)[0]?.count ?? 0);
}

function bump(sql: Sql, key: string, expires: number) {
  const count = Number(query<{ count: number }>(sql, "SELECT count FROM free_premium_velocity WHERE bucket_key=?", key)[0]?.count ?? 0);
  query(
    sql,
    "INSERT INTO free_premium_velocity(bucket_key,count,expires_at) VALUES(?,?,?) ON CONFLICT(bucket_key) DO UPDATE SET count=count+1",
    key,
    count + 1,
    expires,
  );
}

function dayStamp(now: number) {
  return new Date(now).toISOString().slice(0, 10);
}

function dayEnd(now: number) {
  return Date.parse(dayStamp(now) + "T00:00:00Z") + 86400000;
}

function hashFact(value: unknown) {
  return call("free.hash", typeof value === "string" ? value : "");
}

export function syncGrant(sql: Sql | undefined, s: KeyValues, grant: Grant | undefined, now = Date.now()) {
  if (!sql || !grant) return grant;
  const tenant = s.get<Tenant>("tenant:" + grant.tenant_id);
  const license = s.get<License>("license:" + grant.license_id);
  const status = call("free.lifecycle", !!tenant, license?.status ?? "", grant.status) as Grant["status"];
  if (status === grant.status) return grant;
  if (status === "revoked" && grant.machine_hash)
    query(sql, "DELETE FROM free_premium_machines WHERE machine_hash=?", grant.machine_hash);
  query(
    sql,
    "UPDATE free_premium_grants SET status=?, machine_hash=?, updated_at=? WHERE id=?",
    status,
    status === "revoked" ? null : grant.machine_hash,
    now,
    grant.id,
  );
  return { ...grant, status, machine_hash: status === "revoked" ? null : grant.machine_hash, updated_at: now };
}

export function syncTenantGrants(sql: Sql | undefined, s: KeyValues, tenant_id: string, now = Date.now()) {
  if (!sql) return;
  for (const grant of query<Grant>(sql, "SELECT * FROM free_premium_grants WHERE tenant_id=?", tenant_id))
    syncGrant(sql, s, grant, now);
}

function grantIsLive(s: KeyValues, grant: Grant | undefined) {
  if (!grant) return false;
  const tenant = s.get<Tenant>("tenant:" + grant.tenant_id);
  const license = s.get<License>("license:" + grant.license_id);
  return flag("free.live", grant.status, tenant?.status ?? "", license?.status ?? "");
}

function statusPayload(sql: Sql, grant: Grant | undefined, now: number) {
  const found = !!grant;
  const bound = grant?.machine_hash ?? "";
  const next = Number(call("free.nextTransfer", grant?.last_machine_transfer_at ?? 0, now));
  return {
    status: call("free.status", found, grant?.status ?? ""),
    machine_status: call("free.machineStatus", bound),
    machine_bound: bound !== "",
    next_transfer_at: next ? new Date(next).toISOString() : null,
    tenant_id: grant?.tenant_id ?? null,
    license_id: grant?.license_id ?? null,
    gate: grant?.gate ?? call("free.gate"),
    caps: read("free.caps"),
    ip_limit: Number(call("free.ipLimit")),
    asn_limit: Number(call("free.asnLimit")),
    cooldown_days: Number(call("free.cooldown")),
  };
}

export async function bindMachine(
  sql: Sql,
  pepper: string,
  grant: Grant | undefined,
  clientHash: string,
  now = Date.now(),
  atomic: <T>(fn: () => T) => T = (fn) => fn(),
  s?: KeyValues,
) {
  if (s) grant = syncGrant(sql, s, grant, now);
  const incoming = call("free.machine", clientHash);
  check(incoming, "Invalid input");
  const hashed = await pepperMachine(pepper, incoming);
  const claimed = machineRow(sql, hashed);
  const other = !claimed || !grant ? "" : claimed.grant_id === grant.id ? "self" : claimed.grant_id;
  const live = s ? grantIsLive(s, grant) : grant?.status === "active";
  const action = call(
    "free.machineAction",
    !!grant,
    live,
    grant?.machine_hash ?? "",
    hashed,
    other,
    grant?.last_machine_transfer_at ?? 0,
    now,
  );
  try {
    rule("free.machineVerdict", action);
  } catch (error) {
    if (error instanceof Failure) {
      const next = Number(call("free.nextTransfer", grant?.last_machine_transfer_at ?? 0, now));
      if (next) error.next = next;
    }
    throw error;
  }
  check(grant, "FREE_GRANT_MISSING", 404);
  return atomic(() => {
    if (action === "refresh") {
      query(sql, "UPDATE free_premium_machines SET last_seen_at=? WHERE machine_hash=?", now, hashed);
      query(sql, "UPDATE free_premium_grants SET updated_at=? WHERE id=?", now, grant.id);
      return { action, machine_hash: hashed };
    }
    if (action === "transfer" && grant.machine_hash) {
      query(sql, "DELETE FROM free_premium_machines WHERE machine_hash=?", grant.machine_hash);
    }
    query(
      sql,
      "INSERT INTO free_premium_machines(machine_hash,grant_id,tenant_id,first_seen_at,last_seen_at) VALUES(?,?,?,?,?)",
      hashed,
      grant.id,
      grant.tenant_id,
      now,
      now,
    );
    const transferred = action === "transfer" ? now : grant.last_machine_transfer_at;
    query(
      sql,
      "UPDATE free_premium_grants SET machine_hash=?, last_machine_transfer_at=?, updated_at=? WHERE id=?",
      hashed,
      transferred,
      now,
      grant.id,
    );
    return { action, machine_hash: hashed };
  });
}

export async function freePremium(
  operation: string,
  b: Body,
  queryParams: URLSearchParams,
  s: KeyValues,
  sql: Sql | undefined,
  pepper: string,
  secret: () => string,
  atomic: <T>(fn: () => T) => T,
  audit: (id?: string, event?: string) => void,
) {
  rule("free.serviceReady", true, !!pepper.trim(), !!sql);
  const store = sql!;
  const now = Date.now();
  if (operation === "free.status") {
    const tenant_id = queryParams.get("tenant_id") ?? (typeof b.tenant_id === "string" ? b.tenant_id : "");
    const license_id = queryParams.get("license_id") ?? (typeof b.license_id === "string" ? b.license_id : "");
    check(tenant_id || license_id, "Supply tenant_id or license_id");
    const grant = syncGrant(store, s, tenant_id ? grantBy(store, "tenant_id", tenant_id) : grantBy(store, "license_id", license_id), now);
    return { data: statusPayload(store, grant, now) };
  }
  if (operation === "free.machine") {
    const tenant_id = typeof b.tenant_id === "string" ? b.tenant_id : "";
    const license_id = typeof b.license_id === "string" ? b.license_id : "";
    check(tenant_id || license_id, "Supply tenant_id or license_id");
    const grant = tenant_id ? grantBy(store, "tenant_id", tenant_id) : grantBy(store, "license_id", license_id);
    const result = await bindMachine(store, pepper, grant, str(b.machine_hash, 1, 256), now, atomic, s);
    return { data: { ...statusPayload(store, grantBy(store, "id", grant!.id), now), action: result.action } };
  }
  const email_hash = hashFact(b.email_hash);
  const phone_hash = hashFact(b.phone_hash);
  const ip_hash = hashFact(b.ip_hash);
  const asn = Number.isSafeInteger(b.asn) ? Number(b.asn) : 0;
  const hosting = b.hosting === true;
  const day = dayStamp(now);
  const ipKey = call("free.ipBucket", ip_hash, day);
  const asnKey = call("free.asnBucket", String(asn), day);
  rule(
    "free.grant",
    !!email_hash,
    !!phone_hash,
    !!ip_hash,
    asn > 0,
    !!grantBy(store, "email_hash", email_hash),
    !!grantBy(store, "phone_hash", phone_hash),
    velocity(store, ipKey, now),
    flag("free.asnCheck", hosting, String(asn)) ? velocity(store, asnKey, now) : 0,
    hosting,
  );
  const address = email(b.email);
  const old = Array.from(s.list<Tenant>({ prefix: "tenant:" }), (x) => x[1]).find((t) => t.email === address);
  rule("license.tenant", old?.status ?? "");
  const t = tenant(
    old
      ? { name: b.name ?? old.name, company: b.company ?? old.company, status: call("license.tenantStatus", old.status, call("free.plan")) }
      : { email: address, name: b.name, company: b.company, status: "active" },
    old,
  );
  const plan = call("free.plan") as License["plan"];
  const license = await issue(
    {
      tenant_id: t.id,
      license_id: crypto.randomUUID(),
      plan,
      issued_at: new Date(now).toISOString(),
      expires_at: null,
      entitlements: defaults(plan),
    },
    secret(),
  );
  const grant: Grant = {
    id: crypto.randomUUID(),
    tenant_id: t.id,
    license_id: license.id,
    email_hash,
    phone_hash,
    machine_hash: null,
    last_machine_transfer_at: null,
    ip_hash,
    asn,
    gate: call("free.gate"),
    status: "active",
    created_at: now,
    updated_at: now,
  };
  atomic(() => {
    s.put("tenant:" + t.id, t);
    s.put("license:" + license.id, license);
    query(
      store,
      "INSERT INTO free_premium_grants(id,tenant_id,license_id,email_hash,phone_hash,machine_hash,last_machine_transfer_at,ip_hash,asn,gate,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      grant.id,
      grant.tenant_id,
      grant.license_id,
      grant.email_hash,
      grant.phone_hash,
      grant.machine_hash,
      grant.last_machine_transfer_at,
      grant.ip_hash,
      grant.asn,
      grant.gate,
      grant.status,
      grant.created_at,
      grant.updated_at,
    );
    bump(store, ipKey, dayEnd(now));
    if (flag("free.asnCheck", hosting, String(asn))) bump(store, asnKey, dayEnd(now));
    audit(license.id, "free.grant");
  });
  return {
    data: {
      grant: statusPayload(store, grant, now),
      license: { ...license, license_key: license.license_key },
      license_key: license.license_key,
      tenant_id: t.id,
    },
  };
}

export function grantForLicense(sql: Sql | undefined, license_id: string, s?: KeyValues) {
  const grant = sql ? grantBy(sql, "license_id", license_id) : undefined;
  return s ? syncGrant(sql, s, grant) : grant;
}

export function withFreeCaps<T extends { plan: string; entitlements: object }>(license: T) {
  if (!flag("free.tier", license.plan)) return license.entitlements;
  return { ...license.entitlements, free_premium_caps: read("free.caps") };
}
