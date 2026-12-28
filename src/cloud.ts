// The directory uses the same serialized storage and transactions as licenses.
// No provider credentials or provider requests belong in this gate.
import type { KeyValues } from "./adapters/storage.ts";
import type { Config } from "./email.ts";
import { bytes, equal, token } from "./auth.ts";
import { call, flag, read, rule } from "./rules.ts";
import { email, num, str, type Body } from "./input.ts";
import { quote, type Billing, type Hosting } from "./billing.ts";
import { day, issue, licenseStates, limits, tenant, type License, type Plan, type Tenant } from "./licensing.ts";
import { translate } from "./i18n.ts";
import type { Language } from "./languages.ts";

type Atomic = <T>(fn: () => T) => T;
type Stage = "reserved" | "queued" | "database" | "storage" | "deployed" | "active" | "moving";
type Assets = { database: string; db_user: string; bucket: string; host: string };
type Workspace = Assets & {
  id: string;
  slug: string;
  cluster: string;
  destination: string;
  revision: number;
  stage: Stage;
  hold_until: number;
  owner_ref: string;
  invite_id?: string;
  owner: Tenant;
  locale: Language;
  price: ReturnType<typeof cloudQuote>;
  license_id: string;
  subscription: string;
  last_event: number;
  invoice_days: number;
  paid_until: number;
  failed_until: number;
  activated_at: string;
  upgrade_hash?: string;
  pending?: { price: Workspace["price"]; until: number };
  first_total?: number;
  adjustment?: {
    change: string; price: Workspace["price"]; period_end: number; proration_date: number;
    proration_cents: number; due_cents: number;
  };
  settled?: { change: string; outcome: string; invoice: string };
};
type CloudReply = { data: object; mail?: [string, string, string, string?] };
const ticketHash = async (value: string) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(value))), b => b.toString(16).padStart(2, "0")).join("");

export function cloudEnabled(env: Config) {
  return flag("cloud.enabled", env.BLASTO_CLOUD_ENABLED ?? "",
    !!env.BLASTO_CLOUD_SERVICE_SECRET?.trim() && !!env.BLASTO_CLOUD_OPERATOR_SECRET?.trim() &&
    env.BLASTO_CLOUD_SERVICE_SECRET !== env.BLASTO_CLOUD_OPERATOR_SECRET, !!env.BLASTO_CLOUD_CLUSTERS?.trim());
}

export function cloudCheckout(env: Config) {
  return flag("cloud.checkout", env.BLASTO_CLOUD_CHECKOUT_ENABLED ?? "");
}

async function authorize(operation: string, env: Config, request: Request) {
  const operator = call("cloud.role", operation) === "operator";
  const secret = (operator ? env.BLASTO_CLOUD_OPERATOR_SECRET : env.BLASTO_CLOUD_SERVICE_SECRET) || "";
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(s)));
  const [actual, expected] = await Promise.all([digest(request.headers.get("X-Blasto-Service-Secret") ?? ""), digest(secret)]);
  rule("cloud.access", operation, cloudEnabled(env), !!secret.trim() &&
    env.BLASTO_CLOUD_SERVICE_SECRET !== env.BLASTO_CLOUD_OPERATOR_SECRET, equal(actual, expected),
    request.headers.has("Origin") || request.headers.has("Sec-Fetch-Mode"));
}

function cloudQuote(c: Billing, b: Body) {
  const selection = str(b.selection, 1), seats = num(b.seats), interval = str(b.interval, 1);
  rule("cloud.input", seats, c.tiers.team.max_seats, interval);
  const bundle = c.bundles.find(row => row.id === selection);
  const q = quote(c, { hosting: "cloud", interval: call("cloud.period", interval), seats,
    tier: call("cloud.tier", seats), ...(bundle ? { bundle_id: selection } : { sku: selection }) });
  const products = read<string[]>("cloud.products", (bundle?.products ?? [selection]).join(","));
  return { selection, seats, interval, products, software_cents: q.software_cents!,
    hosting: q.hosting as Hosting, total_cents: q.total_cents, trial_days: q.trial_days };
}

function origins(w: Workspace) {
  return read<Tenant["instance_urls"]>("cloud.urls", w.slug, w.price.products.join(","));
}

// A signed check-in lets the provisioner bootstrap exactly the account that
// completed signup. A workspace never receives the global invite service secret.
export async function cloudClaims(s: KeyValues, license: License, valid: boolean): Promise<{
  instance_urls?: Tenant["instance_urls"]; cloud_owner_sha256?: string;
}> {
  const w = s.get<Workspace>("cloud:" + license.tenant_id);
  if (!w) return {};
  rule("cloud.match", w.license_id === license.id);
  const instance_urls = origins(w);
  const digest = flag("cloud.setup", w.stage, valid)
    ? await crypto.subtle.digest("SHA-256", bytes(w.id + "\n" + w.owner.email)) : undefined;
  const cloud_owner_sha256 = digest && Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  return { instance_urls, ...(cloud_owner_sha256 && { cloud_owner_sha256 }) };
}

function receipt(w: Workspace) {
  return { id: w.id, host: w.host, stage: w.stage, revision: w.revision, price: w.price, activated_at: w.activated_at };
}
export function withCloud(s: KeyValues, t: Tenant) {
  const w = s.get<Workspace>("cloud:" + t.id);
  return w ? { ...t, cloud: { host: w.host, stage: w.stage } } : t;
}

// Called inside the same transaction as an authenticated signup invite.
// The opaque reference comes from the website, never from browser input.
export function cloudInvite(
  s: KeyValues, ref: string, inviteId: string, redemption?: { id: string; email: string },
) {
  rule("cloud.reference", ref);
  const row = redemption ? s.get<Workspace>("cloud:" + redemption.id)
    : Array.from(s.list<Workspace>({ prefix: "cloud:" }), ([, value]) => value).find(w => w.owner_ref === ref);
  const live = !!row && flag("cloud.live", row.stage, row.hold_until, Date.now());
  const recorded = live && row.invite_id === inviteId;
  rule("cloud.invite", !!redemption, live, row?.owner_ref === ref && row.owner.email === redemption?.email,
    !!row?.invite_id, recorded, row?.stage ?? "");
  return {
    recorded,
    attach() {
      if (!row || !inviteId) throw Error("Missing Cloud reservation");
      s.put("cloud:" + row.id, { ...row, invite_id: inviteId });
    },
  };
}

export async function cloud(
  operation: string, request: Request, b: Body, env: Config, s: KeyValues, atomic: Atomic, billing: Billing,
  secret: () => string, audit: (id: string, event: string) => void, locale: Language,
): Promise<CloudReply> {
  // The dashboard route has already passed the ordinary owner-session check.
  if (operation !== "cloud.list") await authorize(operation, env, request);
  if (operation === "cloud.quote") {
    const price = cloudQuote(billing, b);
    const savings = price.interval === "annual"
      ? Number(call("cloud.savings", cloudQuote(billing, { ...b, interval: "monthly" }).total_cents, price.total_cents))
      : 0;
    return { data: { price: { ...price, savings_cents: savings } } };
  }
  const now = Date.now();
  const live = (row: Workspace) => flag("cloud.live", row.stage, row.hold_until, now);
  const rows = (expired?: string[]) => {
    const active: Workspace[] = [];
    for (const [key, row] of s.list<Workspace>({ prefix: "cloud:" })) {
      if (live(row)) active.push(row);
      else expired?.push(key);
    }
    return active;
  };
  const persist = (row: Workspace) => {
    s.put("cloud:" + row.id, row);
    audit(row.id, operation + "." + row.stage);
  };
  const place = (active: Workspace[], source = "", requested = "") => {
    const used = active.flatMap(w => [w.cluster, w.destination]).filter(Boolean);
    const name = call("cloud.cluster", env.BLASTO_CLOUD_CLUSTERS ?? "", used.join(","), source, requested);
    rule("cloud.capacity", name);
    return name;
  };
  if (operation === "cloud.list") {
    return { data: { workspaces: rows().map(w => ({ ...receipt(w), cluster: w.cluster, destination: w.destination })) } };
  }
  if (operation === "cloud.reserve") {
    const slug = str(b.slug, 1), owner_ref = str(b.owner_ref, 1);
    rule("cloud.label", slug, ["host","domain","custom_domain","customDomain","instance_urls","bucket","cluster"].some(k => k in b));
    rule("cloud.reference", owner_ref);
    const price = cloudQuote(billing, b), address = email(b.email);
    const invoice_days = num(b.invoice_days ?? 0);
    rule("cloud.terms", price.interval, invoice_days);
    rule("cloud.accept", price.interval, cloudCheckout(env));
    rule("cloud.match", price.total_cents === b.total_cents);
    // Under the Admin gate one snapshot covers uniqueness, capacity and stale holds.
    const expired: string[] = [];
    const active = rows(expired);
    const existing = active.find(w => w.owner_ref === owner_ref);
    const ticket = str(b.upgrade_token ?? "");
    if (ticket) {
      rule("cloud.match", !!existing);
      const row = existing!;
      const person = s.get<Tenant>("tenant:" + row.id);
      const grant = s.get<License>("license:" + row.license_id);
      const valid = equal(bytes(row.upgrade_hash ?? ""), bytes(await ticketHash(ticket)));
      const pending = row.pending;
      rule("cloud.upgrade", row.stage, row.price.interval, price.interval, valid,
        row.slug === slug && row.owner.email === address && person?.email === address &&
          row.price.selection === price.selection && row.price.seats === price.seats &&
          JSON.stringify(row.price.products) === JSON.stringify(price.products),
        !pending || pending.until <= now || JSON.stringify(pending.price) === JSON.stringify(price),
        person?.status ?? "", grant?.status ?? "", invoice_days);
      if (!pending || pending.until <= now) {
        row.pending = { price, until: Number(call("cloud.hold", now, 0)) };
        row.revision++;
        atomic(() => persist(row));
      }
      return { data: { workspace: { ...receipt(row), stage: "upgrade", price } } };
    }
    if (existing) {
      rule("cloud.match", existing.owner.email === address && existing.slug === slug && existing.invoice_days === invoice_days &&
        JSON.stringify(existing.price) === JSON.stringify(price));
      return { data: { workspace: receipt(existing) } };
    }
    const accounts = Array.from(s.list<Tenant>({ prefix: "tenant:" }), ([, t]) => t);
    rule("cloud.reserve", active.some(w => w.slug === slug || w.owner.email === address), accounts.some(t => t.email === address));
    const owner = tenant({ email: address, name: str(b.name, 1), company: str(b.company, 1),
      status: call("cloud.license", price.interval) });
    const row: Workspace = {
      ...read<Assets>("cloud.assets", owner.id, slug), id: owner.id, slug, owner, owner_ref,
      cluster: place(active), destination: "", revision: 1, stage: "reserved", hold_until: Number(call("cloud.hold", now, invoice_days)),
      price, license_id: "", subscription: "", last_event: 0, paid_until: 0, failed_until: 0, invoice_days, activated_at: "", locale,
    };
    atomic(() => {
      // Only untouched holds expire. Never reuse the name of a provisioned tenant.
      for (const key of expired) s.delete(key);
      persist(row);
    });
    return { data: { workspace: receipt(row) } };
  }
  const id = str(b.id, 1), row = s.get<Workspace>("cloud:" + id);
  if (!row || !live(row)) rule("cloud.found", false);
  const w = row!;
  const license = s.get<License>("license:" + w.license_id);
  const current = s.get<Tenant>("tenant:" + id);
  const response = () => {
    const grant = s.get<License>("license:" + w.license_id);
    const t = s.get<Tenant>("tenant:" + id);
    const valid = grant && t && grant.tenant_id === t.id && licenseStates([[grant, t.status]], now)[0].valid;
    return { data: { workspace: { ...receipt(w), available: flag("cloud.open", w.stage, !!valid) },
      tenant_id: id, license: { id: w.license_id } } };
  };
  if (operation === "cloud.status") return response();
  if (operation === "cloud.confirm") {
    const subscription = str(b.subscription ?? "");
    if (w.pending && subscription) {
      const price = w.pending.price;
      rule("cloud.confirm", price.interval, subscription);
      rule("cloud.purchase", w.stage, w.price.interval, current?.status ?? "", license?.status ?? "",
        license?.tenant_id === id && w.owner_ref === b.owner_ref && price.total_cents === b.total_cents,
        rows().some(r => r.subscription === subscription));
      const plan = call("cloud.grant", price.interval, price.seats) as Plan;
      const days = Number(call("cloud.days", price.interval, price.trial_days));
      const updated: License = { ...license!, plan, expires_at: new Date(now + days * day).toISOString(),
        entitlements: limits(plan, { products: price.products, max_users: price.seats }) };
      w.subscription = subscription;
      w.price = price;
      w.revision++;
      delete w.pending;
      delete w.upgrade_hash;
      atomic(() => {
        s.put("tenant:" + id, { ...current, status: "active" });
        s.put("license:" + w.license_id, updated);
        persist(w);
      });
      return response();
    }
    rule("cloud.confirm", w.price.interval, subscription);
    rule("cloud.match", w.owner_ref === b.owner_ref && (w.first_total ?? w.price.total_cents) === b.total_cents);
    if (w.license_id) {
      rule("cloud.match", w.subscription === subscription && !!license && !!current);
      return response();
    }
    rule("cloud.match", !current &&
      !Array.from(s.list<Tenant>({ prefix: "tenant:" }), ([, t]) => t.email).includes(w.owner.email) &&
      (!subscription || !rows().some(r => r.subscription === subscription)));
    const plan = call("cloud.grant", w.price.interval, w.price.seats) as Plan;
    const days = Number(call("cloud.days", w.price.interval, w.price.trial_days));
    const l = await issue({
      tenant_id: id, license_id: crypto.randomUUID(), plan, issued_at: new Date(now).toISOString(),
      expires_at: new Date(now + days * day).toISOString(),
      entitlements: limits(plan, { products: w.price.products, max_users: w.price.seats }),
    }, secret());
    w.license_id = l.id;
    w.subscription = subscription;
    w.stage = "queued";
    w.revision++;
    atomic(() => {
      s.put("tenant:" + id, w.owner);
      s.put("license:" + l.id, l);
      persist(w);
    });
    return response();
  }
  rule("cloud.match", !!current && !!license && license.tenant_id === id);
  if (operation === "cloud.billing") {
    rule("cloud.match", !!w.subscription && w.subscription === b.subscription);
    rule("cloud.match", b.total_cents === w.price.total_cents);
    const created = num(b.created, 1, Number.MAX_SAFE_INTEGER);
    const until = num(b.period_end, 0, 253402300799) * 1000;
    const change = call("cloud.sync", license!.status, created, w.last_event, str(b.status, 1),
      until, now, w.paid_until, w.failed_until);
    if (change !== "ignore") {
      w.last_event = created;
      if (change === "active") {
        w.paid_until = until;
        w.failed_until = 0;
      } else if (change === "suspended_unpaid") w.failed_until = Math.max(until, w.failed_until);
      atomic(() => {
        s.put("license:" + w.license_id, {
          ...license, status: change, ...(change === "active" && { expires_at: new Date(until).toISOString() }),
        });
        persist(w);
      });
    }
    return response();
  }
  rule("cloud.current", w.stage, licenseStates([[license!, current!.status]], now)[0].status, current!.status);
  if (operation === "cloud.seats") {
    const action = str(b.action, 1);
    const change = str(b.change ?? "");
    const pending = w.adjustment;
    const receipt = () => ({ data: { seats: { id, revision: w.revision, current: w.price,
      subscription: w.subscription, period_end: w.paid_until / 1000, pending: w.adjustment, settled: w.settled } } });
    if (action === "status") return receipt();
    if (change && change === w.settled?.change) {
      rule("cloud.match", action === w.settled.outcome && w.settled.invoice === (b.invoice ?? ""));
      return receipt();
    }
    if (action === "preview" || action === "hold") {
      const plan = { selection: w.price.selection, interval: w.price.interval };
      const previous = cloudQuote(billing, { ...plan, seats: w.price.seats });
      const next = cloudQuote(billing, { ...plan, seats: b.seats });
      rule("cloud.resize", w.stage, w.price.interval, w.invoice_days, cloudCheckout(env),
        billing.policy.auto_proration, !pending, !!w.subscription && previous.total_cents === w.price.total_cents &&
        JSON.stringify(next.products) === JSON.stringify(w.price.products), w.paid_until, now, w.price.seats, next.seats);
      if (action === "preview") return { data: { seats: { ...receipt().data.seats, next } } };
      const proration_date = num(b.proration_date, 1, Number.MAX_SAFE_INTEGER);
      const proration_cents = num(b.proration_cents, -12000000000, 12000000000);
      const due_cents = num(b.due_cents, 0, 12000000000);
      rule("cloud.holdSeats", Math.floor(now / 1000), proration_date, next.total_cents, w.price.total_cents,
        proration_cents, due_cents, change, b.revision === w.revision && b.period_end === w.paid_until / 1000 &&
        b.total_cents === next.total_cents && b.subscription === w.subscription, b.customer_approved === true);
      w.adjustment = { change, price: next, period_end: w.paid_until / 1000, proration_date, proration_cents, due_cents };
      w.revision++;
      atomic(() => persist(w));
      return receipt();
    }
    const invoice = str(b.invoice ?? "");
    rule("cloud.settleSeats", action, invoice, b.paid === true, b.total_cents === pending?.price.total_cents &&
      b.paid_cents === pending?.due_cents && b.proration_cents === pending?.proration_cents &&
      w.paid_until / 1000 === pending?.period_end, b.unchanged === true,
      w.stage === "active" && !!pending && pending.change === change && w.subscription === b.subscription);
    w.settled = { change, invoice, outcome: action };
    if (action === "apply") {
      w.first_total ??= w.price.total_cents;
      w.price = pending!.price;
    }
    delete w.adjustment;
    w.revision++;
    atomic(() => {
      if (action === "apply") {
        const plan = call("cloud.grant", w.price.interval, w.price.seats) as Plan;
        s.put("license:" + w.license_id, { ...license!, plan, entitlements: limits(plan,
          { ...license!.entitlements, products: w.price.products, max_users: w.price.seats }) });
      }
      persist(w);
    });
    return receipt();
  }
  if (operation === "cloud.job") {
    return { data: { job: { ...receipt(w), slug: w.slug, cluster: w.cluster, destination: w.destination,
      database: w.database, db_user: w.db_user, bucket: w.bucket, origins: origins(w),
      email: current!.email, name: current!.name, license_key: license!.license_key, next: call("cloud.next", w.stage) } } };
  }
  const stage = str(b.stage) as Stage;
  rule("cloud.match", operation === "cloud.report" && b.revision === w.revision);
  rule("cloud.progress", w.stage, stage, b.verified === true);
  if (stage === "moving") {
    rule("cloud.match", !w.adjustment && (!w.pending || w.pending.until <= now));
    w.destination = place(rows(), w.cluster, str(b.destination, 1));
  }
  if (w.stage === "moving") {
    rule("cloud.match", b.destination === w.destination && typeof b.rollback === "boolean");
    if (!b.rollback) w.cluster = w.destination;
    w.destination = "";
  }
  const opening = stage === "active" && !w.activated_at;
  const ticket = flag("cloud.invitation", opening, w.price.interval, cloudCheckout(env)) ? token() : "";
  if (ticket) w.upgrade_hash = await ticketHash(ticket);
  w.stage = stage;
  w.revision++;
  atomic(() => {
    if (opening) {
      w.activated_at = new Date(now).toISOString();
      const urls = origins(w);
      s.put("tenant:" + id, tenant({ instance_urls: urls }, current));
      if (w.price.interval === "trial")
        s.put("license:" + w.license_id, { ...license, expires_at: new Date(now + w.price.trial_days * day).toISOString() });
    }
    persist(w);
  });
  if (!opening) return response();
  const instructions = translate(w.locale, "cloud.activate", { url: "https://" + w.host + "/#activate" });
  const upgrade = ticket ? "\n\n" + translate(w.locale, "cloud.upgrade", {
    url: call("cloud.upgradeLink", w.locale, w.price.selection, w.slug, w.price.seats, ticket),
  }) : "";
  // Never store the one-use checkout proof in the operator outbox.
  return { ...response(), mail: [current!.email, translate(w.locale, "cloud.ready"), instructions + upgrade, instructions] };
}
