import { invoke } from "./blasto-runtime.ts";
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
export const initialPolicy = {
  default_trial_days: 14,
  annual_discount_pct: 20,
  auto_proration: true,
  payment_offline_grace_days: 7,
  allow_promo_stacking_on_bundle_annual: false,
  grandfathering_months: 12,
  overage_policy: {
    soft_warning: true,
    per_seat_cents: 1500,
    per_worker_cents: 500,
    hard_lock: false,
  },
  refund_cancellation_policy: {
    cancel_at_period_end: true,
    new_annual_refund_days: 14,
  },
};
export function updatePolicy(old: typeof initialPolicy, b: Body) {
  const p = { ...old, ...b },
    o = { ...old.overage_policy, ...object(b.overage_policy ?? {}) },
    r = {
      ...old.refund_cancellation_policy,
      ...object(b.refund_cancellation_policy ?? {}),
    };
  return {
    default_trial_days: num(p.default_trial_days, 1, 3650),
    annual_discount_pct: num(p.annual_discount_pct, 0, 100),
    auto_proration: bool(p.auto_proration),
    payment_offline_grace_days: num(p.payment_offline_grace_days, 0, 365),
    allow_promo_stacking_on_bundle_annual: bool(p.allow_promo_stacking_on_bundle_annual),
    grandfathering_months: num(p.grandfathering_months, 0, 120),
    overage_policy: {
      soft_warning: true,
      hard_lock: false,
      per_seat_cents: num(o.per_seat_cents),
      per_worker_cents: num(o.per_worker_cents),
    },
    refund_cancellation_policy: {
      cancel_at_period_end: bool(r.cancel_at_period_end),
      new_annual_refund_days: num(r.new_annual_refund_days, 0, 365),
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
type Priced = { id: string; monthly_cents: number; annual_cents: number };
// Annual prices are derived in catalog() from the policy's annual discount.
const initialTiers = {
  solo: { max_users: 1, included_workers: 2 },
  team: {
    min_seats: 2,
    max_seats: 100,
    platform_fee_monthly_cents: 4900,
    platform_included_workers: 2,
    included_workers_per_seat: 2,
    worker_pack_size: 5,
    worker_pack_monthly_cents: 2500,
  },
  enterprise: {
    billing_interval: "annual",
    included_bundle: "complete",
    monthly_equivalent_cents: 5900,
    annual_seat_cents: 70800,
    min_seats: 25,
    min_annual_cents: 1770000,
    included_workers_per_seat: 2,
    worker_pack_size: 5,
    volume_discount_threshold_seats: 100,
    volume_tiers: [
      { min_seats: 101, max_seats: 250, discount_pct: 10 },
      { min_seats: 251, max_seats: 500, discount_pct: 15 },
      { min_seats: 501, max_seats: null, discount_pct: 20 },
    ] as { min_seats: number; max_seats: number | null; discount_pct: number }[],
    setup_fees: {
      standard: {
        cents: 750000,
        description:
          "Cloudflare stack install, AI & VCS setup, Core SSO, user import, 2 trainings, 30 days launch support",
      },
      custom: {
        min_cents: 1500000,
        max_cents: 2500000,
        description:
          "Custom domain/network, Docker/Node hardened deploy, migration, custom guardrails, security review support",
      },
    },
  },
};
type Tiers = typeof initialTiers;
// Applies the supplied integer fields and rejects any field that is not editable.
function integers<T extends object>(
  old: T,
  input: Body,
  ranges: Partial<Record<keyof T, [min: number, max?: number]>>,
): T {
  const next = { ...old };
  for (const [name, value] of Object.entries(input)) {
    const key = name as keyof T,
      range = Object.hasOwn(ranges, name) ? ranges[key] : undefined;
    check(range);
    next[key] = num(value, ...range) as T[keyof T];
  }
  return next;
}
const ordered = (min: number, max: number) => check(min <= max, "The minimum cannot exceed the maximum");
export function updateTiers(old: Tiers, b: Body): Tiers {
  check(b.team !== undefined || b.enterprise !== undefined);
  const team = integers(old.team, object(b.team ?? {}), {
    min_seats: [1, 100000],
    max_seats: [1, 100000],
    platform_fee_monthly_cents: [0],
    platform_included_workers: [0, 1000],
    included_workers_per_seat: [0, 1000],
    worker_pack_size: [1, 1000],
    worker_pack_monthly_cents: [0],
  });
  ordered(team.min_seats, team.max_seats);
  const { setup_fees, monthly_equivalent_cents, ...fields } = object(b.enterprise ?? {});
  // Both names describe one price. The annual amount is what customers pay.
  if (monthly_equivalent_cents !== undefined) {
    const annual = num(monthly_equivalent_cents) * 12;
    fields.annual_seat_cents ??= annual;
    check(
      Math.round(num(fields.annual_seat_cents, 0, 120000000) / 12) === monthly_equivalent_cents,
      "The monthly and annual seat prices do not match",
    );
  }
  const enterprise = integers(old.enterprise, fields, {
    annual_seat_cents: [0, 120000000],
    min_seats: [1, 100000],
    min_annual_cents: [0, 1000000000],
    included_workers_per_seat: [0, 1000],
    worker_pack_size: [1, 1000],
  });
  if (fields.annual_seat_cents !== undefined)
    enterprise.monthly_equivalent_cents = Math.round(enterprise.annual_seat_cents / 12);
  const { standard, custom, ...unknown } = object(setup_fees ?? {}),
    fees = old.enterprise.setup_fees;
  check(!Object.keys(unknown).length);
  enterprise.setup_fees = {
    standard: integers(fees.standard, object(standard ?? {}), { cents: [0, 1000000000] }),
    custom: integers(fees.custom, object(custom ?? {}), {
      min_cents: [0, 1000000000],
      max_cents: [0, 1000000000],
    }),
  };
  ordered(enterprise.setup_fees.custom.min_cents, enterprise.setup_fees.custom.max_cents);
  return { ...old, team, enterprise };
}
export function available(
  d: Pick<
    Deal,
    "active" | "expires_at" | "max_redemptions" | "redemptions_count"
  >,
) {
  return (
    d.active &&
    (!d.expires_at || Date.parse(d.expires_at) > Date.now()) &&
    (d.max_redemptions === null || d.redemptions_count < d.max_redemptions)
  );
}
export function initialBilling() {
  return {
    pricing_version: 2,
    policy: structuredClone(initialPolicy),
    tiers: structuredClone(initialTiers),
    products: ["vibe", "bots", "pulse"].map((id, i) => ({
      id,
      name: "Blasto " + id[0].toUpperCase() + id.slice(1),
      monthly_cents: [2900, 3900, 1900][i],
      team_monthly_cents: [2500, 2900, 1500][i] as number | null,
      annual_discount_pct: null as number | null,
      description: i === 2 ? "Real-world problem research tool" : "",
    })),
    bundles: [
      {
        id: "builder",
        name: "Builder Bundle",
        products: ["pulse", "vibe"],
        monthly_cents: 3900,
        team_monthly_cents: 3500,
        bundle_discount_pct: 19,
      },
      {
        id: "operations",
        name: "Operations Bundle",
        products: ["vibe", "bots"],
        monthly_cents: 5500,
        team_monthly_cents: 4500,
        bundle_discount_pct: 19,
      },
      {
        id: "complete",
        name: "Complete Bundle",
        products: ["pulse", "vibe", "bots", "core"],
        monthly_cents: 6900,
        team_monthly_cents: 4900,
        bundle_discount_pct: 21,
      },
    ] as Bundle[],
    deals: [] as Deal[],
  };
}
export type Billing = ReturnType<typeof initialBilling>;
const legacyDiscounts: Record<string, number> = { builder: 10, operations: 15, complete: 25 };
// Upgrades stored v1 data, including data restored from an older snapshot.
export function normalizeBilling(raw: unknown): Billing {
  const base = initialBilling();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const old = raw as Partial<Billing>;
  if ((old.pricing_version ?? 0) >= 2) return old as Billing;
  const overage = { ...base.policy.overage_policy, ...old.policy?.overage_policy };
  if (overage.per_seat_cents === 500) overage.per_seat_cents = 1500;
  if (overage.per_worker_cents === 200) overage.per_worker_cents = 500;
  const products = (old.products ?? base.products).map((p) => ({
    ...p,
    team_monthly_cents:
      p.team_monthly_cents ?? base.products.find((x) => x.id === p.id)?.team_monthly_cents ?? null,
  }));
  // A rounded price only replaces a default whose contents and product prices were never customized.
  const listPrice = (id: string) =>
    id === "core" ||
    products.find((x) => x.id === id)?.monthly_cents === base.products.find((x) => x.id === id)?.monthly_cents;
  const bundles = (old.bundles ?? base.bundles).map((b) => {
    const known = base.bundles.find(
      (x) =>
        x.id === b.id && x.products.length === b.products.length && x.products.every((id) => b.products.includes(id)),
    );
    const row = {
      ...b,
      monthly_cents: b.monthly_cents ?? null,
      team_monthly_cents: b.team_monthly_cents ?? known?.team_monthly_cents ?? null,
    };
    return known &&
      row.monthly_cents === null &&
      b.bundle_discount_pct === legacyDiscounts[b.id] &&
      b.products.every(listPrice)
      ? { ...row, monthly_cents: known.monthly_cents, bundle_discount_pct: known.bundle_discount_pct }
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
    tiers: old.tiers ?? base.tiers,
    products,
    bundles,
    deals: (old.deals ?? []).map((d) => ({ ...d, allow_stacking: d.allow_stacking ?? false })),
  };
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
  check(
    create ? index < 0 : index >= 0,
    create ? "Duplicate ID" : "Unknown ID",
    create ? 409 : 404,
  );
  if (method === "DELETE") {
    if (group === "products")
      check(
        !c.bundles.some((x) => x.products.includes(key)),
        "Remove dependent bundles first",
      );
    if (group !== "deals")
      check(
        !c.deals.some((x) =>
          [...x.applicable_skus, ...x.applicable_bundles].includes(key),
        ),
        "Remove dependent deals first",
      );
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
    check(
      products.filter((x) => x !== "core").length >= 2,
      "Choose two commercial products",
    );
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
      code = str(b.code, 1, 80).toUpperCase();
    check(
      !c.deals.some((x) => x.id !== key && x.code === code),
      "Duplicate code",
    );
    c.deals[at] = {
      id: key,
      code,
      type,
      value:
        type === "lifetime_free_comp"
          ? 0
          : num(b.value, 1, type === "percent_off" ? 100 : 10000000),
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
// Whole percent saved by the Team bundle seat price versus the included Team seat prices.
const teamBundleDiscount = (b: Bundle, monthly_cents: number, rows: Priced[]) => {
  const list = rows.filter((x) => b.products.includes(x.id)).reduce((n, x) => n + x.monthly_cents, 0);
  return list > 0 ? Math.round(((list - monthly_cents) / list) * 100) : b.bundle_discount_pct;
};
const discounted = (n: number, p: number) => Math.round((n * (100 - p)) / 100);
export function catalog(c: Billing, admin = false) {
  const annual = (monthly: number, pct = c.policy.annual_discount_pct) => discounted(monthly * 12, pct);
  const price = (b: Bundle, fixed: number | null, rows: Priced[]) => {
    if (fixed !== null) return { monthly_cents: fixed, annual_cents: annual(fixed) };
    const sum = (k: "monthly_cents" | "annual_cents") =>
      discounted(
        rows.filter((x) => b.products.includes(x.id)).reduce((n, x) => n + x[k], 0),
        b.bundle_discount_pct,
      );
    return { monthly_cents: sum("monthly_cents"), annual_cents: sum("annual_cents") };
  };
  const products = c.products.map((p) => {
    const pct = p.annual_discount_pct ?? c.policy.annual_discount_pct;
    return {
      ...p,
      sku: p.id,
      effective_annual_discount_pct: pct,
      annual_cents: annual(p.monthly_cents, pct),
    };
  });
  // monthly_cents is the resolved price. fixed_monthly_cents is the stored one, null when computed.
  // Stored records that still hold the old default name show the capitalized one.
  const bundleName = (name: string) => (name === "Complete bundle" ? "Complete Bundle" : name);
  const bundles = c.bundles.map((b) => ({
    ...b,
    name: bundleName(b.name),
    fixed_monthly_cents: b.monthly_cents,
    ...price(b, b.monthly_cents, products),
  }));
  // Products without a Team price use their Solo price per seat.
  const teamProducts = products.map((p) => {
    const monthly_cents = p.team_monthly_cents ?? p.monthly_cents;
    return {
      id: p.id,
      sku: p.id,
      name: p.name,
      monthly_cents,
      annual_cents: annual(monthly_cents, p.effective_annual_discount_pct),
    };
  });
  const { solo, team, enterprise } = c.tiers,
    worker_pack_annual_cents = annual(team.worker_pack_monthly_cents);
  return {
    currency: "USD",
    pricing_version: c.pricing_version,
    tiers: {
      solo,
      team: {
        ...team,
        platform_fee_annual_cents: annual(team.platform_fee_monthly_cents),
        worker_pack_annual_cents,
        products: teamProducts,
        bundles: c.bundles.map((b) => {
          const priced = price(b, b.team_monthly_cents, teamProducts);
          return {
            id: b.id,
            name: bundleName(b.name),
            products: b.products,
            // Team bundles report their own discount against the Team seat list price.
            bundle_discount_pct: teamBundleDiscount(b, priced.monthly_cents, teamProducts),
            ...priced,
          };
        }),
      },
      enterprise: { ...enterprise, worker_pack_annual_cents },
    },
    products,
    bundles,
    deals: c.deals.filter((d) => admin || (d.public && available(d))),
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
  check(
    !enterprise || b.interval === undefined || b.interval === "annual",
    "Enterprise tier is billed annually only",
  );
  const interval = enterprise ? "annual" : choice(b.interval ?? "monthly", ["monthly", "annual"]);
  const team = tier === "team";
  const bundle = bundles.find((x) => x.id === b.bundle_id);
  if (enterprise) {
    check([undefined, null, "", included].includes(b.bundle_id as string) && !b.products && !b.sku,
      "Choose one bundle or products");
  } else if (b.bundle_id) {
    check(bundle && !b.products && !b.sku, "Choose one bundle or products");
  }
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
    check(
      interval !== "annual" ||
        !bundleId ||
        override ||
        d.allow_stacking ||
        policy.allow_promo_stacking_on_bundle_annual,
      "Promo codes cannot stack on bundle and annual discounts without an override",
    );
    switch (d.type) {
      case "percent_off":
        price = discounted(price, d.value);
        break;
      case "fixed_amount_off":
        price = Math.max(0, price - d.value);
        break;
      case "free_months":
        price = discounted(
          price,
          Math.min(100, (d.value * 100) / (interval === "annual" ? 12 : 1)),
        );
        break;
      case "trial_extension":
        trial_days += d.value;
        break;
      case "lifetime_free_comp":
        price = 0;
    }
  }
  let proration_cents = null;
  if (b.proration && policy.auto_proration) {
    const p = object(b.proration),
      days = num(p.period_days, 1, 366);
    proration_cents = Math.round(
      ((price - num(p.current_cents, 0, 12000000000)) *
        num(p.remaining_days, 0, days)) /
        days,
    );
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
