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
  overage_policy: {
    soft_warning: true,
    per_seat_cents: 500,
    per_worker_cents: 200,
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
};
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
    policy: structuredClone(initialPolicy),
    products: ["vibe", "bots", "pulse"].map((id, i) => ({
      id,
      name: "Blasto " + id[0].toUpperCase() + id.slice(1),
      monthly_cents: [2900, 3900, 1900][i],
      annual_discount_pct: null as number | null,
      description: i === 2 ? "Real-world problem research tool" : "",
    })),
    bundles: [
      {
        id: "builder",
        name: "Builder Bundle",
        products: ["pulse", "vibe"],
        bundle_discount_pct: 10,
      },
      {
        id: "operations",
        name: "Operations Bundle",
        products: ["vibe", "bots"],
        bundle_discount_pct: 15,
      },
      {
        id: "complete",
        name: "Complete bundle",
        products: ["pulse", "vibe", "bots", "core"],
        bundle_discount_pct: 25,
      },
    ],
    deals: [] as Deal[],
  };
}
export type Billing = ReturnType<typeof initialBilling>;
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
  check(/^[a-z0-9_-]+$/.test(key) && key !== "core", "Invalid ID");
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
    c.bundles[at] = {
      id: key,
      name: str(b.name, 1, 100),
      products,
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
const discounted = (n: number, p: number) => Math.round((n * (100 - p)) / 100);
export function catalog(c: Billing, admin = false) {
  const products = c.products.map((p) => {
    const pct = p.annual_discount_pct ?? c.policy.annual_discount_pct;
    return {
      ...p,
      sku: p.id,
      effective_annual_discount_pct: pct,
      annual_cents: discounted(p.monthly_cents * 12, pct),
    };
  });
  const bundles = c.bundles.map((b) => {
    const sum = (k: "monthly_cents" | "annual_cents") =>
      discounted(
        products
          .filter((x) => b.products.includes(x.id))
          .reduce((n, x) => n + x[k], 0),
        b.bundle_discount_pct,
      );
    return {
      ...b,
      monthly_cents: sum("monthly_cents"),
      annual_cents: sum("annual_cents"),
    };
  });
  return {
    currency: "USD",
    products,
    bundles,
    deals: c.deals.filter((d) => admin || (d.public && available(d))),
    policy: c.policy,
  };
}
export function quote(c: Billing, b: Body) {
  const { products, bundles, policy } = catalog(c, true);
  const interval = choice(b.interval ?? "monthly", ["monthly", "annual"]);
  const bundle = b.bundle_id
    ? bundles.find((x) => x.id === b.bundle_id)
    : undefined;
  check(
    !b.bundle_id || (bundle && !b.products && !b.sku),
    "Choose one bundle or products",
  );
  const items = bundle
    ? [bundle]
    : list(b.products ?? [b.sku]).map((id) => {
        const p = products.find((x) => x.id === id);
        check(p, "Unknown SKU");
        return p;
      });
  check(items.length, "Choose products");
  const subtotal_cents = items.reduce(
    (n, x) => n + (interval === "annual" ? x.annual_cents : x.monthly_cents),
    0,
  );
  let price = subtotal_cents,
    trial_days = policy.default_trial_days;
  if (b.deal_code) {
    const d = c.deals.find((x) => x.code === str(b.deal_code).toUpperCase());
    check(d && available(d), "Inactive or invalid deal");
    if (d.applicable_bundles.length || d.applicable_skus.length)
      check(
        bundle
          ? d.applicable_bundles.includes(bundle.id)
          : items.every((x) => d.applicable_skus.includes(x.id)),
        "Deal does not apply",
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
    interval,
    subtotal_cents,
    discount_cents: subtotal_cents - price,
    total_cents: price,
    trial_days,
    proration_cents,
  };
}
