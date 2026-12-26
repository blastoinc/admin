import { invoke } from "./blasto-runtime.ts";
import { call, flag, millis, read, recall, rule } from "./rules.ts";
import {
  type Body,
  bool,
  check,
  choice,
  date,
  list,
  num,
  str,
  object,
} from "./input.ts";
// The default prices, tiers and policy live in blasto/catalog.blasto.
export const initialBilling = () => read<Billing>("billing.defaults");
function editable(group: string, name: string, value: unknown) {
  const whole = Number.isSafeInteger(value);
  rule("billing.field", group, name, whole, whole ? value as number : 0);
  return value as number;
}
export function updatePolicy(old: Billing["policy"], b: Body): Billing["policy"] {
  const p = { ...old, ...b },
    o = { ...old.overage_policy, ...object(b.overage_policy ?? {}) },
    r = {
      ...old.refund_cancellation_policy,
      ...object(b.refund_cancellation_policy ?? {}),
    };
  return {
    default_trial_days: editable("policy", "default_trial_days", p.default_trial_days),
    annual_discount_pct: editable("policy", "annual_discount_pct", p.annual_discount_pct),
    auto_proration: bool(p.auto_proration),
    payment_offline_grace_days: editable("policy", "payment_offline_grace_days", p.payment_offline_grace_days),
    allow_promo_stacking_on_bundle_annual: bool(p.allow_promo_stacking_on_bundle_annual),
    grandfathering_months: editable("policy", "grandfathering_months", p.grandfathering_months),
    overage_policy: {
      soft_warning: true,
      hard_lock: false,
      per_seat_cents: editable("overage", "per_seat_cents", o.per_seat_cents),
      per_worker_cents: editable("overage", "per_worker_cents", o.per_worker_cents),
    },
    refund_cancellation_policy: {
      cancel_at_period_end: bool(r.cancel_at_period_end),
      new_annual_refund_days: editable("refund", "new_annual_refund_days", r.new_annual_refund_days),
    },
  };
}
const types = [
  "percent_off",
  "fixed_amount_off",
  "free_months",
  "trial_extension",
  "lifetime_free_comp",
] as const;
export type Deal = {
  id: string;
  code: string;
  type: (typeof types)[number];
  value: number;
  active: boolean;
  expires_at: string | null;
  max_redemptions: number | null;
  redemptions_count: number;
  applicable_skus: string[];
  applicable_bundles: string[];
  public: boolean;
  allow_stacking: boolean;
};
type Bundle = {
  id: string;
  name: string;
  products: string[];
  // Null computes the price from product prices and bundle_discount_pct.
  monthly_cents: number | null;
  team_monthly_cents: number | null;
  bundle_discount_pct: number;
};
type Product = {
  id: string;
  name: string;
  monthly_cents: number;
  team_monthly_cents: number | null;
  annual_discount_pct: number | null;
  description: string;
};
type Tiers = {
  free: {
    monthly_cents: number;
    annual_cents: number;
    max_users: number;
    max_workspaces: number;
    max_projects: number;
    included_workers: number;
    products: string[];
    evaluation_days: number;
    evaluation_products: string[];
    byok: boolean;
    self_hosted: boolean;
  };
  solo: { max_users: number; included_workers: number };
  team: {
    min_seats: number;
    max_seats: number;
    platform_fee_monthly_cents: number;
    platform_included_workers: number;
    included_workers_per_seat: number;
    worker_pack_size: number;
    worker_pack_monthly_cents: number;
  };
  enterprise: {
    billing_interval: string;
    included_bundle: string;
    monthly_equivalent_cents: number;
    annual_seat_cents: number;
    min_seats: number;
    min_annual_cents: number;
    included_workers_per_seat: number;
    worker_pack_size: number;
    volume_discount_threshold_seats: number;
    volume_tiers: { min_seats: number; max_seats: number | null; discount_pct: number }[];
    setup_fees: {
      standard: { cents: number; description: string };
      custom: { min_cents: number; max_cents: number; description: string };
    };
  };
};
export type Billing = {
  pricing_version: number;
  policy: {
    default_trial_days: number;
    annual_discount_pct: number;
    auto_proration: boolean;
    payment_offline_grace_days: number;
    allow_promo_stacking_on_bundle_annual: boolean;
    grandfathering_months: number;
    overage_policy: {
      soft_warning: boolean;
      per_seat_cents: number;
      per_worker_cents: number;
      hard_lock: boolean;
    };
    refund_cancellation_policy: { cancel_at_period_end: boolean; new_annual_refund_days: number };
  };
  tiers: Tiers;
  products: Product[];
  bundles: Bundle[];
  deals: Deal[];
};
// Applies the supplied integer fields. Blasto rejects any field that is not editable.
function integers<T extends object>(group: string, old: T, input: Body): T {
  const next = { ...old } as Body;
  for (const [name, value] of Object.entries(input)) next[name] = editable(group, name, value);
  return next as T;
}
export function updateTiers(old: Tiers, b: Body): Tiers {
  check(b.free !== undefined || b.solo !== undefined || b.team !== undefined || b.enterprise !== undefined);
  const free = integers("free", old.free, object(b.free ?? {}));
  const solo = integers("solo", old.solo, object(b.solo ?? {}));
  const team = integers("team", old.team, object(b.team ?? {}));
  rule("billing.ordered", team.min_seats, team.max_seats);
  const { setup_fees, monthly_equivalent_cents, ...fields } = object(b.enterprise ?? {});
  // Both names describe one price. The annual amount is what customers pay.
  if (monthly_equivalent_cents !== undefined) {
    const monthly = editable("enterprise", "monthly_equivalent_cents", monthly_equivalent_cents);
    fields.annual_seat_cents ??= Number(call("billing.annualSeat", monthly));
    rule("billing.seatPrices", editable("enterprise", "annual_seat_cents", fields.annual_seat_cents), monthly);
  }
  const enterprise = integers("enterprise", old.enterprise, fields);
  if (fields.annual_seat_cents !== undefined)
    enterprise.monthly_equivalent_cents = Number(call("billing.monthlySeat", enterprise.annual_seat_cents));
  const { standard, custom, ...unknown } = object(setup_fees ?? {}),
    fees = old.enterprise.setup_fees;
  check(!Object.keys(unknown).length);
  enterprise.setup_fees = {
    standard: integers("standard", fees.standard, object(standard ?? {})),
    custom: integers("custom", fees.custom, object(custom ?? {})),
  };
  rule("billing.ordered", enterprise.setup_fees.custom.min_cents, enterprise.setup_fees.custom.max_cents);
  return { ...old, free, solo, team, enterprise };
}
type Limited = Pick<Deal, "active" | "expires_at" | "max_redemptions" | "redemptions_count">;
/** Which deals or codes can be used now. */
export function availability(rows: Limited[]) {
  const open: boolean[] = [];
  for (let i = 0; i < rows.length; i += 200)
    open.push(...read<boolean[]>("billing.available", Date.now(), ...rows.slice(i, i + 200).flatMap((row) => [
      !!row.active, row.expires_at ? millis(row.expires_at) : -1, row.max_redemptions ?? -1, row.redemptions_count,
    ])));
  return open;
}
export const available = (row: Limited) => availability([row])[0];
function v2Catalog(base: Billing, old: Partial<Billing>): Billing {
  const overage = { ...base.policy.overage_policy, ...old.policy?.overage_policy };
  for (const name of ["per_seat_cents", "per_worker_cents"] as const)
    overage[name] = Number(call("billing.overage", name, overage[name]));
  const products = (old.products ?? base.products).map((p) => ({
    ...p,
    team_monthly_cents:
      p.team_monthly_cents ??
      (p.id === "vibe" ? 2500 : p.id === "bots" ? 2900 : p.id === "pulse" ? 1500 : null),
  }));
  // A rounded price only replaces a default whose contents and product prices were never customized.
  const v2Monthly = (id: string) =>
    id === "vibe" ? 2900 : id === "bots" ? 3900 : id === "pulse" ? 1900 : undefined;
  const listPrice = (id: string) =>
    id === "core" || products.find((x) => x.id === id)?.monthly_cents === v2Monthly(id);
  const v2Bundles: Record<string, { monthly: number; team: number; discount: number }> = {
    builder: { monthly: 3900, team: 3500, discount: 19 },
    operations: { monthly: 5500, team: 4500, discount: 19 },
    complete: { monthly: 6900, team: 4900, discount: 21 },
  };
  const bundles = (old.bundles ?? base.bundles).map((b) => {
    const known = v2Bundles[b.id];
    const row = {
      ...b,
      monthly_cents: b.monthly_cents ?? null,
      team_monthly_cents: b.team_monthly_cents ?? known?.team ?? null,
    };
    return known &&
      row.monthly_cents === null &&
      flag("billing.legacy", b.id, b.bundle_discount_pct ?? -1) &&
      b.products.every(listPrice)
      ? { ...row, monthly_cents: known.monthly, bundle_discount_pct: known.discount }
      : row;
  });
  return {
    ...old,
    pricing_version: 2,
    policy: {
      ...base.policy,
      ...old.policy,
      overage_policy: overage,
      refund_cancellation_policy: {
        ...base.policy.refund_cancellation_policy,
        ...old.policy?.refund_cancellation_policy,
      },
    },
    tiers: {
      ...base.tiers,
      ...old.tiers,
      solo: { max_users: 1, included_workers: 2, ...old.tiers?.solo },
      team: {
        min_seats: 2, max_seats: 100, platform_fee_monthly_cents: 4900, platform_included_workers: 2,
        included_workers_per_seat: 2, worker_pack_size: 5, worker_pack_monthly_cents: 2500,
        ...old.tiers?.team,
      },
      enterprise: { ...base.tiers.enterprise, ...old.tiers?.enterprise },
    },
    products,
    bundles,
    deals: (old.deals ?? []).map((d) => ({ ...d, allow_stacking: d.allow_stacking ?? false })),
  };
}
function v3Catalog(base: Billing, old: Billing): Billing {
  const overage = { ...old.policy.overage_policy };
  for (const name of ["per_seat_cents", "per_worker_cents"] as const)
    overage[name] = Number(call("billing.overageV3", name, overage[name]));
  const products = old.products.map((p) => {
    const next = base.products.find((x) => x.id === p.id);
    if (p.id === "vibe" && p.monthly_cents === 2900)
      return {
        ...p,
        monthly_cents: next?.monthly_cents ?? p.monthly_cents,
        team_monthly_cents: p.team_monthly_cents === 2500 ? next?.team_monthly_cents ?? 2000 : p.team_monthly_cents,
      };
    return p;
  });
  const v2Price = (id: string) =>
    id === "builder" ? 3900 : id === "operations" ? 5500 : id === "complete" ? 6900 : undefined;
  const v2Team = (id: string) =>
    id === "builder" ? 3500 : id === "operations" ? 4500 : id === "complete" ? 4900 : undefined;
  const bundles = old.bundles.map((b) => {
    const known = base.bundles.find(
      (x) =>
        x.id === b.id && x.products.length === b.products.length && x.products.every((id) => b.products.includes(id)),
    );
    if (!known || !flag("billing.v2", b.id, b.bundle_discount_pct ?? -1)) return b;
    return {
      ...b,
      monthly_cents: b.monthly_cents === v2Price(b.id) ? known.monthly_cents : b.monthly_cents,
      team_monthly_cents: b.team_monthly_cents === v2Team(b.id) ? known.team_monthly_cents : b.team_monthly_cents,
      bundle_discount_pct:
        b.monthly_cents === v2Price(b.id) ? known.bundle_discount_pct : b.bundle_discount_pct,
    };
  });
  const solo = old.tiers?.solo ?? base.tiers.solo;
  const team = old.tiers?.team ?? base.tiers.team;
  return {
    ...old,
    pricing_version: 3,
    policy: { ...old.policy, overage_policy: overage },
    tiers: {
      free: { ...base.tiers.free, ...old.tiers?.free },
      solo: {
        ...solo,
        included_workers: solo.included_workers === 2 ? 3 : solo.included_workers,
      },
      team: {
        ...team,
        platform_fee_monthly_cents: team.platform_fee_monthly_cents === 4900 ? 2900 : team.platform_fee_monthly_cents,
        platform_included_workers: team.platform_included_workers === 2 ? 0 : team.platform_included_workers,
      },
      enterprise: old.tiers?.enterprise ?? base.tiers.enterprise,
    },
    products,
    bundles,
  };
}
// Upgrades stored v1 or v2 data, including data restored from an older snapshot.
export function normalizeBilling(raw: unknown): Billing {
  const base = initialBilling();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const old = raw as Partial<Billing>;
  const version = old.pricing_version ?? 0;
  if (version >= 3) {
    const current = old as Billing;
    return current.tiers?.free ? current : { ...current, tiers: { ...base.tiers, ...current.tiers, free: base.tiers.free } };
  }
  const v2 = version >= 2 ? (old as Billing) : v2Catalog(base, old);
  return v3Catalog(base, {
    ...v2,
    tiers: { ...base.tiers, ...v2.tiers, free: v2.tiers?.free ?? base.tiers.free },
    policy: {
      ...base.policy,
      ...v2.policy,
      overage_policy: { ...base.policy.overage_policy, ...v2.policy?.overage_policy },
      refund_cancellation_policy: {
        ...base.policy.refund_cancellation_policy,
        ...v2.policy?.refund_cancellation_policy,
      },
    },
  });
}
export function change(
  c: Billing,
  kind: string,
  id: string | undefined,
  method: string,
  input: Body,
) {
  const group = choice(kind, ["products", "bundles", "deals"] as const);
  const rows = c[group],
    create = method === "POST";
  const key = str(
    id ?? input.id ?? (group === "deals" ? crypto.randomUUID() : undefined),
    1,
    64,
  );
  check(!key.includes("\0") && invoke("slug", key) === "true", "Invalid ID");
  const index = rows.findIndex((x) => x.id === key);
  rule("billing.change", method, index >= 0);
  if (method === "DELETE") {
    rule("billing.remove", group,
      c.bundles.some((x) => x.products.includes(key)),
      c.deals.some((x) => [...x.applicable_skus, ...x.applicable_bundles].includes(key)));
    rows.splice(index, 1);
    return key;
  }
  const b: Body = { ...rows[index], ...input },
    at = create ? rows.length : index;
  const skus = c.products.map((x) => x.id);
  if (group === "products")
    c.products[at] = {
      id: key,
      name: str(b.name, 1, 100),
      description: str(b.description ?? ""),
      monthly_cents: num(b.monthly_cents),
      team_monthly_cents: b.team_monthly_cents == null ? null : num(b.team_monthly_cents),
      annual_discount_pct:
        b.annual_discount_pct == null
          ? null
          : num(b.annual_discount_pct, 0, 100),
    };
  if (group === "bundles") {
    const products = list(b.products).map((v) => choice(v, [...skus, "core"]));
    rule("billing.contents", products.filter((x) => x !== "core").length);
    // A changed percentage without a price returns the bundle to computed pricing.
    const existing = create ? undefined : c.bundles[index];
    const pctChanged =
      input.bundle_discount_pct !== undefined &&
      input.bundle_discount_pct !== existing?.bundle_discount_pct;
    const fixed = (k: "monthly_cents" | "team_monthly_cents") =>
      b[k] == null || (input[k] === undefined && pctChanged)
        ? null
        : num(b[k]);
    c.bundles[at] = {
      id: key,
      name: str(b.name, 1, 100),
      products,
      monthly_cents: fixed("monthly_cents"),
      team_monthly_cents: fixed("team_monthly_cents"),
      bundle_discount_pct: num(b.bundle_discount_pct, 0, 100),
    };
  }
  if (group === "deals") {
    const type = choice(b.type, types),
      code = str(b.code, 1, 80).toUpperCase(),
      most = Number(call("billing.dealLimit", type));
    check(
      !c.deals.some((x) => x.id !== key && x.code === code),
      "Duplicate code",
    );
    c.deals[at] = {
      id: key,
      code,
      type,
      value: most && num(b.value, 1, most),
      active: bool(b.active ?? true),
      public: bool(b.public ?? true),
      allow_stacking: bool(b.allow_stacking ?? false),
      expires_at: date(b.expires_at),
      max_redemptions:
        b.max_redemptions == null ? null : num(b.max_redemptions, 1),
      redemptions_count: num(b.redemptions_count ?? 0),
      applicable_skus: list(b.applicable_skus ?? []).map((v) =>
        choice(v, skus),
      ),
      applicable_bundles: list(b.applicable_bundles ?? []).map((v) =>
        choice(
          v,
          c.bundles.map((x) => x.id),
        ),
      ),
    };
  }
  return key;
}
type Rated = { id: string; monthly_cents: number; effective_annual_discount_pct: number };
type Priced = { monthly_cents: number; annual_cents: number; bundle_discount_pct: number };
// Products per Blasto call. Each call returns or reads at most this many list items,
// far below the 1,024 items a list holds, and stays within the input and output byte limits.
const priceBatch = 500;
const lines = (rows: string[][]) => rows.map((row) => row.join("\t")).join("\n");
/** Computes annual product prices and all bundle prices in batches of products. */
function priced(c: Billing, rows: Rated[], fixed: "monthly_cents" | "team_monthly_cents") {
  const team = fixed === "team_monthly_cents";
  const annual: number[] = [];
  for (let i = 0; i < rows.length; i += priceBatch) {
    const batch = rows.slice(i, i + priceBatch);
    annual.push(...read<number[]>("billing.annuals",
      lines(batch.map((p) => [String(p.monthly_cents), String(p.effective_annual_discount_pct)]))));
  }
  const bundles: Priced[] = c.bundles.map((b) => {
    // Sum the bundle members batch by batch, then price the bundle from the sums.
    let sums = [0, 0];
    // Only the bundle members are summed, so the work follows the bundle, not the whole catalog.
    const members = rows.flatMap((p, j) => b.products.includes(p.id) ? [[p, annual[j]] as const] : []);
    for (let i = 0; i < members.length; i += priceBatch) {
      const batch = members.slice(i, i + priceBatch).map(([p, yearly]) => [
        "1", String(p.monthly_cents), String(yearly),
      ]);
      sums = read<number[]>("billing.bundleSums", lines(batch), sums[0], sums[1]);
    }
    const [monthly_cents, annual_cents, bundle_discount_pct] = read<number[]>("billing.bundlePrice",
      sums[0], sums[1], b[fixed] != null, b[fixed] ?? 0, b.bundle_discount_pct,
      c.policy.annual_discount_pct, team);
    return { bundle_discount_pct, monthly_cents, annual_cents };
  });
  return { annual, bundles };
}
export function catalog(c: Billing, admin = false) {
  const annual = (monthly: number) =>
    Number(call("billing.annual", monthly, c.policy.annual_discount_pct));
  const rated = c.products.map((p) => ({
    ...p,
    sku: p.id,
    effective_annual_discount_pct: p.annual_discount_pct ?? c.policy.annual_discount_pct,
  }));
  const solo = priced(c, rated, "monthly_cents");
  const products = rated.map((p, i) => ({ ...p, annual_cents: solo.annual[i] }));
  // monthly_cents is the resolved price. fixed_monthly_cents is the stored one, null when computed.
  const bundles = c.bundles.map((b, i) => ({
    ...b,
    name: recall("billing.name", b.name),
    fixed_monthly_cents: b.monthly_cents,
    ...solo.bundles[i],
  }));
  // Products without a Team price use their Solo price per seat.
  const seats = rated.map((p) => ({ ...p, monthly_cents: p.team_monthly_cents ?? p.monthly_cents }));
  const team = priced(c, seats, "team_monthly_cents");
  const teamProducts = seats.map(({ id, sku, name, monthly_cents }, i) =>
    ({ id, sku, name, monthly_cents, annual_cents: team.annual[i] }));
  const { tiers } = c,
    worker_pack_annual_cents = annual(tiers.team.worker_pack_monthly_cents);
  const open = availability(c.deals);
  return {
    currency: "USD",
    pricing_version: c.pricing_version,
    tiers: {
      free: tiers.free,
      solo: tiers.solo,
      team: {
        ...tiers.team,
        platform_fee_annual_cents: annual(tiers.team.platform_fee_monthly_cents),
        worker_pack_annual_cents,
        products: teamProducts,
        // Team bundles report their own discount against the Team seat list price.
        bundles: bundles.map(({ id, name, products }, i) => ({ id, name, products, ...team.bundles[i] })),
      },
      enterprise: { ...tiers.enterprise, worker_pack_annual_cents },
    },
    products,
    bundles,
    deals: c.deals.filter((d, i) => admin || (d.public && open[i])),
    policy: c.policy,
  };
}
interface Line {
  setup_cents: number;
  seat_unit_cents: number;
  subtotal_cents: number;
  billed_seats: number;
  volume_discount_pct: number;
  included_workers: number;
  total_included_workers: number;
  platform_fee_cents: number;
  seats_total_cents: number;
  worker_packs_cents: number;
  first_year_total_cents: number;
}
export function quote(c: Billing, b: Body) {
  const { products, bundles, policy, tiers } = c;
  const tier = choice(b.tier ?? "solo", ["solo", "team", "enterprise"]),
    enterprise = tier === "enterprise",
    included = tiers.enterprise.included_bundle;
  rule("billing.interval", tier, b.interval !== undefined, typeof b.interval === "string" ? b.interval : "");
  const interval = enterprise ? "annual" : choice(b.interval ?? "monthly", ["monthly", "annual"]);
  const team = tier === "team";
  const bundle = bundles.find((x) => x.id === b.bundle_id);
  rule("billing.selection", enterprise,
    enterprise ? ![undefined, null, ""].includes(b.bundle_id as string) : !!b.bundle_id,
    enterprise ? b.bundle_id === included : !!bundle, !!(b.products || b.sku));
  const bundleId = enterprise ? included : bundle?.id;
  const items = enterprise ? [] : bundle
    ? products.filter((p) => bundle.products.includes(p.id))
    : list(b.products ?? [b.sku]).map((id) => {
        const p = products.find((x) => x.id === id);
        check(p, "Unknown SKU");
        return p;
      });
  check(bundleId || items.length, "Choose products");
  const fixed = bundle && (team ? bundle.team_monthly_cents : bundle.monthly_cents);
  const rates = fixed != null
    ? [{ monthly: fixed, discount: policy.annual_discount_pct }]
    : items.map((p) => ({
        monthly: team ? p.team_monthly_cents ?? p.monthly_cents : p.monthly_cents,
        discount: p.annual_discount_pct ?? policy.annual_discount_pct,
      }));
  const t = tiers.team, e = tiers.enterprise;
  const seats = team ? num(b.seats ?? t.min_seats, t.min_seats, t.max_seats)
    : enterprise ? num(b.seats ?? e.min_seats, 1, 100000) : 1;
  const extra_worker_packs = team || enterprise
    ? num(b.extra_worker_packs ?? 0, 0, team ? 1000 : 10000) : 0;
  const setup_tier = enterprise ? choice(b.setup_tier ?? "none", ["none", "standard", "custom"]) : "none";
  const { standard, custom } = e.setup_fees;
  const customSetup = setup_tier !== "custom" ? 0
    : num(b.setup_cents === undefined ? custom.min_cents : b.setup_cents, custom.min_cents, custom.max_cents);
  const line: Line = JSON.parse(invoke("quote", JSON.stringify({
    tier, annual: interval === "annual", discount: policy.annual_discount_pct,
    rates, bundleDiscount: fixed == null && bundle ? bundle.bundle_discount_pct : 0,
    enterpriseUnit: e.annual_seat_cents, seats, minimum: e.min_seats,
    floor: enterprise ? e.min_annual_cents : 0,
    platform: team ? t.platform_fee_monthly_cents : 0,
    baseWorkers: team ? t.platform_included_workers : 0,
    perSeat: enterprise ? e.included_workers_per_seat : team ? t.included_workers_per_seat : tiers.solo.included_workers,
    packs: extra_worker_packs, packSize: enterprise ? e.worker_pack_size : t.worker_pack_size,
    packPrice: t.worker_pack_monthly_cents,
    setup: { tier: setup_tier, standard: standard.cents, custom: customSetup },
  })));
  const { setup_cents, seat_unit_cents, subtotal_cents, included_workers, seats_total_cents, worker_packs_cents } = line;
  let price = subtotal_cents,
    trial_days = policy.default_trial_days;
  if (b.deal_code) {
    const d = c.deals.find((x) => x.code === str(b.deal_code).toUpperCase());
    check(d && available(d), "Inactive or invalid deal");
    if (d.applicable_bundles.length || d.applicable_skus.length)
      check(
        bundleId
          ? d.applicable_bundles.includes(bundleId)
          : items.every((x) => d.applicable_skus.includes(x.id)),
        "Deal does not apply",
      );
    const override = bool(b.override_stacking ?? false);
    rule("billing.stacking", interval === "annual", !!bundleId, override,
      !!d.allow_stacking, !!policy.allow_promo_stacking_on_bundle_annual);
    price = Number(call("billing.deal", d.type, d.value, price, interval === "annual"));
    trial_days = Number(call("billing.trial", d.type, d.value, trial_days));
  }
  let proration_cents = null;
  if (b.proration && policy.auto_proration) {
    const p = object(b.proration),
      days = num(p.period_days, 1, 366);
    proration_cents = Number(call("billing.proration", price,
      num(p.current_cents, 0, 12000000000), num(p.remaining_days, 0, days), days));
  }
  return {
    ...((team || enterprise) && {
      seats, included_workers, extra_worker_packs, seat_unit_cents,
      seats_total_cents, worker_packs_cents, setup_cents,
    }),
    ...(team && {
      platform_fee_cents: line.platform_fee_cents,
      total_included_workers: line.total_included_workers,
    }),
    ...(enterprise && {
      billed_seats: line.billed_seats, volume_discount_pct: line.volume_discount_pct,
      setup_tier, first_year_total_cents: line.first_year_total_cents - (subtotal_cents - price),
    }),
    tier,
    interval,
    subtotal_cents,
    discount_cents: subtotal_cents - price,
    total_cents: price,
    trial_days,
    proration_cents,
  };
}
