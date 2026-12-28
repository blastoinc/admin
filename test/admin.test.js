import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("../scripts/loader.mjs", import.meta.url);
const { AdminDO } = await import("../src/index.ts");
const { totp } = await import("../src/auth.ts");
const { verifyOffline, day } = await import("../src/licensing.ts");
const user = { username: "owner", password: "test password" };
const email = "test@blasto.dev";
const serviceHeader = { "X-Blasto-Service-Secret": "test-only" };
function client(env = {}, language = "en") {
  if (!("BLASTO_INVITE_SERVICE_SECRET" in env)) env.BLASTO_INVITE_SERVICE_SECRET = "test-only";
  const map = new Map();
  const storage = {
    transactionSync: (fn) => fn(),
    kv: {
      get: (k) => structuredClone(map.get(k)),
      put: (k, v) => map.set(k, structuredClone(v)),
      delete: (k) => map.delete(k),
      list: ({ prefix }) =>
        structuredClone(
          [...map].filter(([k]) => k.startsWith(prefix)).reverse(),
        ),
    },
  };
  let pending = Promise.resolve();
  const state = {
    storage,
    blockConcurrencyWhile(fn) {
      const result = pending.then(fn);
      pending = result.then(
        () => {},
        () => {},
      );
      return result;
    },
  };
  let app = new AdminDO(state, env),
    cookie = "";
  async function api(path, body, status = 200, method = body ? "POST" : "GET") {
    const res = await app.fetch(
      new Request("https://admin.blasto.dev/api/" + path, {
        method,
        headers: {
          ...(path.endsWith("invites/redeem") ? serviceHeader : {}),
          cookie,
          "Accept-Language": language,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }),
    );
    const data = await res.json();
    assert.equal(res.status, status, path);
    assert.equal(
      data.api_version,
      /^(health$|migrations\/|updates\/|recovery\/)/.test(path)
        ? "2026-12-22"
        : "1",
    );
    const header = res.headers.get("set-cookie");
    if (header) {
      assert.match(header, /HttpOnly.*SameSite=Lax.*Secure/);
      cookie = header.split(";")[0];
    }
    return data;
  }
  return {
    api,
    fetch: (request) => app.fetch(request),
    kv: storage.kv,
    setup: () => api("auth/setup", user),
    restart: () => (app = new AdminDO(state, env)),
  };
}
test("owner setup is exclusive, all operator collections require sessions", async () => {
  const { api, setup } = client();
  assert.equal((await api("auth/session")).setup_required, true);
  for (const path of [
    "overview",
    "audit",
    "outbox",
    "tenants",
    "licenses",
    "codes",
  ])
    await api("admin/" + path, undefined, 401);
  await setup();
  await api("auth/setup", user, 409);
  assert.equal((await api("auth/session")).authenticated, true);
  await api("auth/logout", {});
  await api("admin/overview", undefined, 401);
  await api("auth/login", { ...user, password: "incorrect" }, 401);
  await api("auth/login", user);
});
test("RFC 6238 vector, enrollment and login challenge, removal", async () => {
  assert.equal(await totp("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ", 59000), "287082");
  const { api, setup } = client();
  await setup();
  const { secret } = await api("auth/totp/setup", {});
  await api("auth/totp/enable", { code: "bad" }, 400);
  await api("auth/totp/enable", { code: await totp(secret) });
  await api("auth/logout", {});
  await api("auth/login", user, 401);
  await api("auth/login", { ...user, totp: await totp(secret) });
  await api("auth/totp/disable", { code: "bad" }, 400);
  await api("auth/totp/disable", { code: await totp(secret) });
  assert.equal((await api("auth/session")).totp_enabled, false);
});
test("comp grants, signed claims, live overrides, tenant CRUD and audit", async () => {
  const secret = "test-only";
  const { api, setup } = client({ LICENSE_SIGNING_SECRET: secret });
  await setup();
  const { tenant } = await api("admin/tenants", {
    email,
    company: "Blasto Inc",
  });
  const tenant_id = tenant.id;
  const { license, license_key } = await api("admin/licenses", {
    tenant_id,
    plan: "free_comp",
    entitlements: { max_users: 9, products: ["core"] },
    send_email: true,
  });
  assert.equal(license.expires_at, null);
  assert.match(license_key, /^BLASTO-[\w-]+\.[\w-]+$/);
  const offline = await verifyOffline(license_key, secret);
  assert.equal(offline.entitlements.max_users, 9);
  assert.equal(offline.is_comped, true);
  assert.equal(await verifyOffline(license_key, "other"), null);
  assert.equal(await verifyOffline(license_key + "x", secret), null);
  const verify = () => api("licenses/verify", { license_key });
  assert.deepEqual(await verify(), offline);
  assert.equal(
    (
      await api("licenses/verify", {
        license_key: license_key + "!",
        tenant_id,
      })
    ).valid,
    false,
  );
  for (const status of ["suspended", "revoked", "active"]) {
    await api("admin/licenses/" + license.id + "/status", { status });
    assert.equal((await verify()).status, status);
    assert.equal(
      (await api("licenses/verify", { tenant_id })).valid,
      status === "active",
    );
  }
  assert.equal((await api("admin/overview")).comped_licenses, 1);
  assert.ok(
    (await api("admin/audit")).audit.some(
      (e) => e.action === "license.revoked",
    ),
  );
  const [mail] = (await api("admin/outbox")).outbox;
  assert.ok(mail.html.includes(license_key) && mail.text.includes(license_key));
  await api(
    "admin/tenants/" + tenant_id,
    { status: "suspended" },
    200,
    "PATCH",
  );
  assert.equal((await verify()).valid, false);
  await api("admin/tenants/" + tenant_id, undefined, 200, "DELETE");
  assert.equal((await api("admin/licenses")).licenses.length, 0);
});
test("trial defaults, extension, persistent secret and expiry", async () => {
  const { api, setup, restart } = client();
  await setup();
  const { license: l } = await api("admin/licenses", {
    email,
    plan: "trial",
    send_email: true,
  });
  restart();
  assert.equal(
    (await api("licenses/verify", { license_key: l.license_key }))
      .trial_days_remaining,
    14,
  );
  let remaining = 14;
  for (const days of [14, 30]) {
    const { license } = await api("admin/licenses/" + l.id + "/extend", {
      days,
      send_email: true,
    });
    remaining += days;
    assert.equal(license.trial_days_remaining, remaining);
    assert.equal(
      (await api("licenses/verify", { license_key: license.license_key }))
        .valid,
      true,
    );
  }
  assert.equal(
    (await api("licenses/verify", { license_key: l.license_key })).valid,
    false,
  );
  assert.equal((await api("admin/outbox")).outbox.length, 3);
  const { license } = await api("admin/licenses", {
    email,
    plan: "free_comp",
    expires_at: new Date(Date.now() - day),
  });
  assert.equal(license.status, "expired");
});
test("redemption is serialized, enforces limits, dates and plan, and updates tenant", async () => {
  const { api, setup } = client();
  await setup();
  const make = async (opts) =>
    (await api("admin/codes", { plan: "trial", ...opts })).code;
  const single = await make({ send_email: true, email });
  const claim = (c, status = 200) =>
    api(
      "licenses/redeem",
      {
        code: c.code,
        email,
        company: "Blasto",
        plan: "enterprise",
        send_email: true,
      },
      status,
    );
  const [{ license }] = await Promise.all([claim(single), claim(single, 400)]);
  assert.equal(license.plan, "trial");
  const multi = await make({ plan: "free_comp", max_redemptions: 2 });
  await claim(multi);
  await claim(multi);
  await claim(multi, 400);
  await claim(await make({ expires_at: new Date(0) }), 400);
  assert.equal((await api("admin/tenants")).tenants.length, 1);
  assert.equal(
    (await api("admin/codes")).codes.find((c) => c.id === multi.id)
      .redemptions_count,
    2,
  );
  assert.equal(
    (await api("admin/audit")).audit.filter((e) => e.action === "code.redeem")
      .length,
    3,
  );
  assert.equal((await api("admin/outbox")).outbox.length, 4);
  await api("admin/codes/" + multi.id, undefined, 200, "DELETE");
});
test("email binding receives multipart content and failed delivery persists", async () => {
  const sent = [];
  const { api, setup } = client({
    EMAIL_FROM: email,
    EMAIL: {
      send: (m) => {
        if (sent.length) throw Error();
        sent.push(m);
      },
    },
  });
  await setup();
  const body = { email, plan: "pro", send_email: true };
  assert.equal((await api("admin/licenses", body)).delivery, "sent");
  assert.ok(sent[0].html && sent[0].text);
  assert.equal((await api("admin/licenses", body)).delivery, "failed");
  assert.equal((await api("admin/outbox")).outbox.length, 1);
});
test("discovery, annual and bundle prices, policy persistence and proration", async () => {
  const { api, setup, restart } = client();
  assert.ok(
    (await api("capabilities")).capabilities.includes("licenses.verify"),
  );
  const catalog = () => api("billing/catalog");
  const c = await catalog();
  assert.deepEqual(
    c.products.map((p) => p.id),
    ["vibe", "bots", "pulse"],
  );
  assert.equal(c.products[2].name, "Blasto Pulse");
  assert.match(c.products[2].description, /research/);
  for (const p of c.products)
    assert.equal(p.annual_cents, p.monthly_cents * 12 * 0.8);
  assert.deepEqual(
    c.bundles.map((x) => x.products),
    [
      ["pulse", "vibe"],
      ["vibe", "bots"],
      ["pulse", "vibe", "bots", "core"],
    ],
  );
  assert.deepEqual(
    c.bundles.map((b) => [b.monthly_cents, b.annual_cents, b.bundle_discount_pct]),
    [
      [3900, 37440, 19],
      [5500, 52800, 19],
      [6900, 66240, 21],
    ],
  );
  assert.equal(c.pricing_version, 2);
  assert.deepEqual(c.tiers.solo, { max_users: 1, included_workers: 2 });
  assert.equal(c.tiers.team.platform_fee_annual_cents, 47040);
  assert.equal(c.tiers.team.worker_pack_annual_cents, 24000);
  assert.deepEqual(
    c.tiers.team.products.map((p) => [p.id, p.monthly_cents, p.annual_cents]),
    [
      ["vibe", 2500, 24000],
      ["bots", 2900, 27840],
      ["pulse", 1500, 14400],
    ],
  );
  assert.deepEqual(
    c.tiers.team.bundles.map((b) => [b.id, b.monthly_cents, b.annual_cents]),
    [
      ["builder", 3500, 33600],
      ["operations", 4500, 43200],
      ["complete", 4900, 47040],
    ],
  );
  assert.equal(c.tiers.enterprise.annual_seat_cents, 70800);
  assert.equal(c.tiers.enterprise.worker_pack_annual_cents, 24000);
  assert.equal(c.policy.allow_promo_stacking_on_bundle_annual, false);
  assert.equal(c.policy.grandfathering_months, 12);
  assert.equal(c.policy.overage_policy.per_seat_cents, 1500);
  assert.equal(c.policy.overage_policy.per_worker_cents, 500);
  assert.equal(c.policy.payment_offline_grace_days, 7);
  assert.equal(c.policy.overage_policy.hard_lock, false);
  assert.equal(c.policy.refund_cancellation_policy.new_annual_refund_days, 14);
  await api("admin/billing", undefined, 401);
  await setup();
  const preview = {
    products: ["vibe", "bots"],
    proration: { current_cents: 2900, remaining_days: 15, period_days: 30 },
  };
  assert.equal(
    (await api("admin/billing/quote", preview)).proration_cents,
    1950,
  );
  await api("admin/billing/policy", { annual_discount_pct: 101 }, 400, "PUT");
  await api(
    "admin/billing/policy",
    {
      annual_discount_pct: 10,
      auto_proration: false,
      default_trial_days: 21,
      overage_policy: { per_worker_cents: 123 },
    },
    200,
    "PUT",
  );
  restart();
  assert.equal((await catalog()).products[0].annual_cents, 31320);
  assert.equal((await catalog()).policy.overage_policy.per_worker_cents, 123);
  assert.equal(
    (await api("admin/billing/quote", preview)).proration_cents,
    null,
  );
  assert.equal(
    (await api("admin/licenses", { plan: "trial", email })).license
      .trial_days_remaining,
    21,
  );
  const expiry = new Date(Date.now() + day).toISOString();
  const { license_key } = await api("admin/licenses", {
    email,
    plan: "team",
    expires_at: expiry,
  });
  assert.equal(
    Date.parse((await api("licenses/verify", { license_key })).grace_until),
    Date.parse(expiry) + 7 * day,
  );
});
test("deals restrict scope, expiry, visibility and usage without consuming preview codes", async () => {
  const { api, setup } = client();
  await setup();
  const deals = "admin/billing/deals",
    quote = "admin/billing/quote";
  for (const [type, value, total] of [
    ["percent_off", 25, 20880],
    ["fixed_amount_off", 1000, 26840],
    ["free_months", 2, 23200],
    ["trial_extension", 7, 27840],
    ["lifetime_free_comp", 0, 0],
  ]) {
    const { id } = await api(deals, {
      type,
      value,
      code: type,
      applicable_skus: ["vibe"],
      max_redemptions: 1,
    });
    const body = { sku: "vibe", deal_code: type, interval: "annual" };
    const q = await api(quote, body);
    assert.equal(q.total_cents, total);
    assert.equal(q.trial_days, type === "trial_extension" ? 21 : 14);
    await api(quote, { ...body, sku: "bots" }, 400);
    await api(quote, body);
    await api(deals + "/" + id, { redemptions_count: 1 }, 200, "PATCH");
    await api(quote, body, 400);
    await api(deals + "/" + id, undefined, 200, "DELETE");
  }
  const { id } = await api(deals, {
    code: "bundle",
    type: "percent_off",
    value: 50,
    applicable_bundles: ["builder"],
    public: false,
  });
  const body = { bundle_id: "builder", deal_code: "bundle" };
  assert.equal((await api(quote, body)).total_cents, 1950);
  await api(quote, { ...body, bundle_id: "complete" }, 400);
  assert.equal((await api("billing/catalog")).deals.length, 0);
  for (const patch of [
    { public: true },
    { active: false },
    { active: true, expires_at: new Date(0) },
  ]) {
    await api(deals + "/" + id, patch, 200, "PATCH");
    assert.equal(
      (await api("billing/catalog")).deals.length,
      patch.public ? 1 : 0,
    );
  }
  await api(quote, body, 400);
});
test("catalog changes validate references and recompute prices", async () => {
  const { api, setup } = client();
  await setup();
  const products = "admin/billing/products",
    bundles = "admin/billing/bundles";
  await api(products, { id: "extra", name: "Blasto", monthly_cents: 100 });
  await api(bundles, {
    id: "pair",
    name: "Pair",
    products: ["extra", "pulse"],
    bundle_discount_pct: 10,
  });
  await api(products + "/extra", undefined, 400, "DELETE");
  await api(products + "/extra", { monthly_cents: 1100 }, 200, "PATCH");
  const result = await api(
    bundles + "/pair",
    { bundle_discount_pct: 20 },
    200,
    "PATCH",
  );
  assert.equal(result.bundles.at(-1).monthly_cents, 2400);
  const patch = async (body, status = 200) =>
    (await api(bundles + "/pair", body, status, "PATCH")).bundles?.at(-1);
  const priced = await patch({ monthly_cents: 2500, team_monthly_cents: 2000 });
  assert.equal(priced.monthly_cents, 2500);
  assert.equal(priced.annual_cents, 24000);
  const teamPrice = async () => (await api("billing/catalog")).tiers.team.bundles.at(-1).monthly_cents;
  assert.equal(await teamPrice(), 2000);
  assert.equal((await patch({ name: "Renamed" })).monthly_cents, 2500);
  await patch({ monthly_cents: -1 }, 400);
  await patch({ team_monthly_cents: "20" }, 400);
  assert.equal((await patch({ monthly_cents: null })).monthly_cents, 2400);
  assert.equal(await teamPrice(), 2000);
  await patch({ monthly_cents: 2500 });
  assert.equal((await patch({ bundle_discount_pct: 10 })).monthly_cents, 2700);
  // Extra has no Team price, so its Solo price applies: (1100 + 1500) less 10%.
  assert.equal(await teamPrice(), 2340);
  await api(bundles + "/pair", undefined, 200, "DELETE");
  await api(products + "/extra", undefined, 200, "DELETE");
});

test("Team quotes add the platform fee, seats and worker packs", async () => {
  const { api, setup } = client();
  await setup();
  const quote = (body, status) => api("admin/billing/quote", { tier: "team", ...body }, status);
  for (const [bundle_id, seats, total] of [
    ["complete", 5, 29400],
    ["complete", 10, 53900],
    ["complete", 20, 102900],
    ["builder", 2, 11900],
    ["operations", 2, 13900],
  ]) {
    const q = await quote({ bundle_id, seats });
    assert.equal(q.total_cents, total);
    assert.equal(q.tier, "team");
    assert.equal(q.seats, seats);
    assert.equal(q.included_workers, seats * 2);
    assert.equal(q.platform_fee_cents, 4900);
    assert.equal(q.setup_cents, 0);
  }
  const monthly = await quote({ bundle_id: "complete", seats: 5, extra_worker_packs: 1 });
  assert.equal(monthly.worker_packs_cents, 2500);
  assert.equal(monthly.total_cents, 31900);
  assert.equal(monthly.included_workers, 15);
  const annual = await quote({
    bundle_id: "complete", seats: 5, extra_worker_packs: 1, interval: "annual",
  });
  assert.equal(annual.platform_fee_cents, 47040);
  assert.equal(annual.seat_unit_cents, 47040);
  assert.equal(annual.seats_total_cents, 235200);
  assert.equal(annual.worker_packs_cents, 24000);
  assert.equal(annual.total_cents, 306240);
  assert.equal((await quote({ sku: "vibe" })).total_cents, 9900);
  assert.equal((await quote({ products: ["vibe", "bots"] })).seat_unit_cents, 5400);
  assert.equal(
    (await quote({
      bundle_id: "complete", seats: 5,
      proration: { current_cents: 19400, remaining_days: 15, period_days: 30 },
    })).proration_cents,
    5000,
  );
  for (const seats of [1, 101, 2.5]) await quote({ sku: "vibe", seats }, 400);
  await quote({ sku: "vibe", extra_worker_packs: -1 }, 400);
  await quote({}, 400);
  await quote({ tier: "other", sku: "vibe" }, 400);
  const solo = await api("admin/billing/quote", { sku: "vibe" });
  assert.equal(solo.tier, "solo");
  assert.equal(solo.total_cents, 2900);
});
test("Enterprise quotes enforce annual billing, the floor, volume discounts and setup fees", async () => {
  const { api, setup } = client();
  await setup();
  const quote = (body, status) => api("admin/billing/quote", { tier: "enterprise", ...body }, status);
  const first = await quote({ setup_tier: "standard" });
  assert.equal(first.interval, "annual");
  assert.equal(first.seats, 25);
  assert.equal(first.included_workers, 50);
  assert.equal(first.total_cents, 1770000);
  assert.equal(first.setup_cents, 750000);
  assert.equal(first.first_year_total_cents, 2520000);
  for (const [seats, billed, pct, total] of [
    [10, 25, 0, 1770000],
    [50, 50, 0, 3540000],
    [100, 100, 0, 7080000],
    [150, 150, 10, 9558000],
    [300, 300, 15, 18054000],
    [600, 600, 20, 33984000],
  ]) {
    const q = await quote({ seats });
    assert.equal(q.seats, seats);
    assert.equal(q.billed_seats, billed);
    assert.equal(q.volume_discount_pct, pct);
    assert.equal(q.seats_total_cents, total);
    assert.equal(q.first_year_total_cents, total);
  }
  const packs = await quote({ extra_worker_packs: 2, bundle_id: "complete" });
  assert.equal(packs.total_cents, 1818000);
  assert.equal(packs.included_workers, 60);
  assert.equal((await quote({ setup_tier: "custom" })).setup_cents, 1500000);
  assert.equal((await quote({ setup_tier: "custom", setup_cents: 2500000 })).setup_cents, 2500000);
  for (const setup_cents of [1499999, 2500001, null])
    await quote({ setup_tier: "custom", setup_cents }, 400);
  await quote({ setup_tier: "other" }, 400);
  await quote({ bundle_id: "builder" }, 400);
  await quote({ sku: "vibe" }, 400);
  const denied = await quote({ interval: "monthly", locale: "es" }, 400);
  assert.equal(denied.error, "Enterprise tier is billed annually only");
  assert.equal(denied.message, "El nivel Empresa solo se factura anualmente");
});
test("promo codes stack on bundle and annual discounts only with an override", async () => {
  const { api, setup } = client();
  await setup();
  const { id } = await api("admin/billing/deals", { code: "save", type: "percent_off", value: 10 });
  const quote = (body, status) => api("admin/billing/quote", { deal_code: "save", ...body }, status);
  const bundle = { bundle_id: "builder", interval: "annual" };
  const blocked = [
    [bundle, 33696],
    [{ ...bundle, tier: "team" }, 102816],
    [{ tier: "enterprise" }, 1593000],
  ];
  for (const [body, total] of blocked) {
    assert.equal(
      (await quote(body, 400)).error,
      "Promo codes cannot stack on bundle and annual discounts without an override",
    );
    await quote({ ...body, override_stacking: "yes" }, 400);
    assert.equal((await quote({ ...body, override_stacking: true })).total_cents, total);
  }
  assert.equal((await quote({ bundle_id: "builder" })).total_cents, 3510);
  assert.equal((await quote({ sku: "vibe", interval: "annual" })).total_cents, 25056);
  const allow = (allow_stacking) =>
    api("admin/billing/deals/" + id, { allow_stacking }, 200, "PATCH");
  await allow(true);
  for (const [body, total] of blocked) assert.equal((await quote(body)).total_cents, total);
  await allow(false);
  await quote(bundle, 400);
  await api("admin/billing/policy", { allow_promo_stacking_on_bundle_annual: true }, 200, "PUT");
  assert.equal((await quote(bundle)).total_cents, 33696);
});
const billingV1 = () => ({
  policy: {
    default_trial_days: 21,
    annual_discount_pct: 20,
    auto_proration: true,
    payment_offline_grace_days: 10,
    overage_policy: { soft_warning: true, per_seat_cents: 500, per_worker_cents: 200, hard_lock: false },
    refund_cancellation_policy: { cancel_at_period_end: true, new_annual_refund_days: 30 },
  },
  products: [
    ["vibe", 2900], ["bots", 3900], ["pulse", 1900], ["extra", 1100],
  ].map(([id, monthly_cents]) => ({
    id, name: id, monthly_cents, annual_discount_pct: null, description: "",
  })),
  bundles: [
    ["builder", ["pulse", "vibe"], 10],
    ["operations", ["vibe", "bots"], 15],
    ["complete", ["pulse", "vibe", "bots", "core"], 25],
    ["pair", ["extra", "pulse"], 10],
  ].map(([id, products, bundle_discount_pct]) => ({ id, name: id, products, bundle_discount_pct })),
  deals: [{
    id: "kept", code: "KEPT", type: "percent_off", value: 5, active: true, public: true,
    expires_at: null, max_redemptions: null, redemptions_count: 3,
    applicable_skus: ["extra"], applicable_bundles: [],
  }],
});
test("stored v1 billing upgrades defaults and preserves customizations", async () => {
  const { api, setup, kv } = client();
  await setup();
  kv.put("billing", billingV1());
  const c = await api("billing/catalog");
  assert.equal(c.pricing_version, 2);
  assert.deepEqual(
    c.bundles.map((b) => [b.id, b.monthly_cents, b.bundle_discount_pct]),
    [["builder", 3900, 19], ["operations", 5500, 19], ["complete", 6900, 21], ["pair", 2700, 10]],
  );
  assert.deepEqual(c.products.map((p) => p.team_monthly_cents), [2500, 2900, 1500, null]);
  assert.deepEqual(c.deals, [{ ...billingV1().deals[0], allow_stacking: false }]);
  assert.equal(c.policy.default_trial_days, 21);
  assert.equal(c.policy.payment_offline_grace_days, 10);
  assert.equal(c.policy.refund_cancellation_policy.new_annual_refund_days, 30);
  assert.equal(c.policy.overage_policy.per_seat_cents, 1500);
  assert.equal(c.policy.overage_policy.per_worker_cents, 500);
  assert.equal(c.policy.grandfathering_months, 12);
  await api("admin/billing/policy", { default_trial_days: 14 }, 200, "PUT");
  assert.equal(kv.get("billing").pricing_version, 2);
});
test("v1 normalization leaves customized defaults alone and is idempotent", async () => {
  const { normalizeBilling, initialBilling } = await import("../src/billing.ts");
  assert.deepEqual(normalizeBilling(undefined), initialBilling());
  const v1 = billingV1();
  v1.policy.overage_policy.per_seat_cents = 700;
  v1.products[1].monthly_cents = 4900; // Affects operations and complete.
  v1.bundles[0].bundle_discount_pct = 12;
  const v2 = normalizeBilling(v1);
  assert.equal(v2.policy.overage_policy.per_seat_cents, 700);
  assert.equal(v2.policy.overage_policy.per_worker_cents, 500);
  assert.equal(v2.products[1].monthly_cents, 4900);
  assert.deepEqual(
    v2.bundles.map((b) => [b.monthly_cents, b.bundle_discount_pct, b.team_monthly_cents]),
    [[null, 12, 3500], [null, 15, 4500], [null, 25, 4900], [null, 10, null]],
  );
  // Values that match an old default stay put once the data is v2.
  v2.policy.overage_policy.per_seat_cents = 500;
  assert.deepEqual(normalizeBilling(structuredClone(v2)), v2);
});
test("Solo licenses issue, redeem and verify alongside existing plans", async () => {
  const secret = "test-only";
  const { api, setup } = client({ LICENSE_SIGNING_SECRET: secret });
  assert.deepEqual((await api("capabilities")).plans, [
    "free", "free_comp", "trial", "solo", "pro", "team", "enterprise",
  ]);
  await setup();
  assert.equal((await api("admin/licenses", { email, plan: "free" }, 400)).error, "FREE_GRANT_REQUIRED");
  const expires_at = new Date(Date.now() + day).toISOString();
  for (const [plan, users, shared, ai] of [
    ["free_comp", 1, false, false],
    ["trial", 5, true, true],
    ["solo", 1, false, true],
    ["pro", 5, true, true],
    ["team", 20, true, true],
    ["enterprise", 100, true, true],
  ]) {
    const { license_key } = await api("admin/licenses", { email, plan, expires_at });
    const info = await api("licenses/verify", { license_key });
    assert.equal(info.valid, true);
    assert.equal(info.plan, plan);
    assert.equal((await verifyOffline(license_key, secret)).plan, plan);
    const { products, ...limits } = info.entitlements;
    assert.deepEqual(limits, {
      max_users: users,
      max_workers: 2 * users,
      max_bots: users,
      max_projects: 5 * users,
      storage_gb: 10 * users,
      shared_spaces: shared,
      ai_features: ai,
    });
    assert.equal(
      info.grace_until && Date.parse(info.grace_until),
      ["free_comp", "trial"].includes(plan) ? null : Date.parse(expires_at) + 7 * day,
    );
  }
  const { code } = await api("admin/codes", { plan: "solo" });
  assert.match(code.code, /^BLASTO-SOLO-/);
  assert.equal((await api("licenses/redeem", { code: code.code, email })).license.plan, "solo");
});

test("discovery, timed grants, offline expiry, and explicit delivery opt-in", async () => {
  const secret = "local-test-secret";
  const { api, setup } = client({ LICENSE_SIGNING_SECRET: secret });
  const { capabilities } = await api("capabilities");
  assert.ok(
    capabilities.includes("licenses.verify") &&
      capabilities.includes("licenses.redeem"),
  );
  await setup();
  const { license: l } = await api("admin/licenses", {
    email,
    plan: "trial",
    duration_days: 30,
  });
  assert.equal(l.trial_days_remaining, 30);
  assert.deepEqual(l.entitlements.products, ["core", "vibe", "bots", "pulse", "command-center"]);
  assert.equal(
    (await verifyOffline(l.license_key, secret, Date.parse(l.expires_at)))
      .status,
    "expired",
  );
  await api("admin/licenses/" + l.id + "/extend", {
    days: 14,
    send_email: false,
  });
  const { code } = await api("admin/codes", {
    email,
    plan: "team",
    send_email: false,
  });
  await api("licenses/redeem", {
    email,
    code: code.code,
    send_email: false,
    instance_urls: { core: "https://blasto.dev" },
  });
  assert.equal((await api("admin/outbox")).outbox.length, 0);
  assert.equal(
    (await api("admin/tenants")).tenants[0].instance_urls.core,
    "https://blasto.dev",
  );
});

test("v5 service contract matches discovery and protects every owner route", async () => {
  const { readFile } = await import("node:fs/promises");
  const spec = JSON.parse(
    await readFile(new URL("../spec/service.blastospec", import.meta.url), "utf8"),
  );
  const { api } = client();
  assert.equal(spec.version, 5);
  assert.deepEqual(spec.products, ["core", "vibe", "bots", "pulse"]);
  const [contract] = spec.provides;
  assert.deepEqual(spec.plans, (await api("capabilities")).plans);
  assert.deepEqual(
    contract.capabilities,
    (await api("capabilities")).capabilities,
  );
  for (const { path, method, auth } of contract.endpoints) {
    if (path.startsWith("/api/admin/")) assert.equal(auth, "owner");
    if (auth === "owner")
      await api(
        path.slice(5).replace(":id", "sample"),
        method === "GET" ? undefined : {},
        401,
        method,
      );
  }
});

test("negotiated session, localized errors and optional email locale preserve API v1", async () => {
  const { api, setup } = client({}, "en;q=.2, es-MX;q=.9");
  assert.equal((await api("auth/session")).locale, "es");
  const denied = await api("admin/overview", undefined, 401);
  assert.equal(denied.error, "Sign in required");
  assert.equal(denied.message, "Inicie sesión");
  await setup();
  const { license } = await api("admin/licenses", {
    plan: "trial",
    email,
    send_email: true,
    locale: "en-GB",
  });
  const { license: extended } = await api(
    "admin/licenses/" + license.id + "/extend",
    {
      days: 14,
      send_email: true,
    },
  );
  const subjects = (await api("admin/outbox")).outbox.map((m) => m.subject);
  assert.ok(subjects.some((text) => text.startsWith("Welcome to Blasto")));
  const expiry = new Intl.DateTimeFormat("es-ES", {
    dateStyle: "medium",
    timeStyle: "medium",
    timeZone: "UTC",
  }).format(new Date(extended.expires_at));
  assert.ok(
    subjects.includes("Prueba de Blasto ampliada hasta el " + expiry + " UTC"),
  );
});

test("signed check-in enforces payment, revocation, expiry and offline deadlines", async () => {
  const { accessState, verifyManifest } = await import("../src/licensing.ts");
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const exportKey = async (format, key) =>
    Buffer.from(await crypto.subtle.exportKey(format, key)).toString("base64");
  const pub = await exportKey("spki", pair.publicKey);
  const { setup, api } = client({
    LICENSE_ED25519_PRIVATE_KEY: await exportKey("pkcs8", pair.privateKey),
    LICENSE_ED25519_PUBLIC_KEY: pub,
  });
  await setup();
  const { license } = await api("admin/licenses", { plan: "trial", email });
  const path = "admin/licenses/" + license.id;
  const checkin = (status = 200) =>
    api("v1/licenses/checkin", { license_key: license.license_key }, status);
  const active = await verifyManifest((await checkin()).signed, pub);
  assert.equal(active.state, "active");
  assert.equal(active.is_trial, true);
  assert.equal(active.is_comped, false);
  assert.equal(active.trial_days_remaining, 14);
  const issued = Date.parse(active.issuedAt);
  assert.equal(accessState(active, issued - 300_000), "active");
  assert.equal(accessState(active, issued - 300_001), "suspended_unpaid");
  assert.equal(accessState({ ...active, expires_at: active.issuedAt }, issued), "suspended_unpaid");
  for (const field of ["issuedAt", "nextCheckInAt", "expires_at"]) {
    assert.equal(accessState({ ...active, [field]: "invalid" }, issued), "suspended_unpaid");
  }
  assert.equal(active.renewUrl, "https://admin.blasto.dev");
  assert.equal(active.offlineGraceHours, 72);
  assert.equal(await verifyManifest("A" + (await checkin()).signed, pub), null);
  const next = Date.parse(active.nextCheckInAt);
  assert.equal(accessState(active, next - 1), "active");
  assert.equal(accessState(active, next), "grace");
  assert.equal(accessState(active, next + 3 * day), "suspended_unpaid");
  for (const status of ["suspended_unpaid", "revoked"]) {
    await api(path + "/status", { status });
    const blocked = await checkin(402);
    assert.equal(blocked.code, "LICENSE_SUSPENDED");
    const denied = await verifyManifest(blocked.signed, pub);
    assert.equal(denied.state, status);
    assert.equal(accessState(denied), "suspended_unpaid");
    if (status === "suspended_unpaid")
      assert.equal((await api(path + "/extend", {}, 402)).code, blocked.code);
    await api(path + "/status", { status: "restore" });
    assert.equal((await checkin()).state, "active");
  }
  const tenantPath = "admin/tenants/" + license.tenant_id;
  await api(tenantPath, {status: "suspended_unpaid"}, 200, "PATCH");
  assert.equal((await checkin(402)).access, "suspended_unpaid");
  const rejected = await api("admin/licenses", {email, plan: "trial"}, 402);
  assert.equal(rejected.code, "LICENSE_SUSPENDED");
  await api(tenantPath, {status: "active"}, 200, "PATCH");
  assert.equal((await checkin()).state, "active");
  const { license: expired } = await api("admin/licenses", {
    plan: "pro", email, expires_at: new Date(Date.now() - day).toISOString(),
  });
  const endpoint = "v1/licenses/checkin";
  assert.equal((await api(endpoint, {license_key: expired.license_key}, 402)).state, "expired");
  const expires_at = new Date(Date.now() + day).toISOString();
  for (const invalid of [null, "invalid", expired.expires_at]) {
    await api("admin/licenses/" + expired.id + "/status", { status: "active", expires_at: invalid }, 400);
  }
  const renewed = await api("admin/licenses/" + expired.id + "/status", {
    status: "restore", expires_at,
  });
  assert.ok(renewed.license.license_key === expired.license_key);
  const result = await api(endpoint, { license_key: expired.license_key }, 200);
  const restored = await verifyManifest(result.signed, pub);
  assert.equal(restored.state, "active");
  assert.equal(restored.expires_at, expires_at);
  assert.equal(result.expires_at, expires_at);

  const { license: comp } = await api("admin/licenses", { plan: "free_comp", email });
  const comped = await verifyManifest((await api(endpoint, { license_key: comp.license_key })).signed, pub);
  assert.equal(comped.is_trial, false);
  assert.equal(comped.is_comped, true);
  assert.equal(comped.trial_days_remaining, null);
});

test("local CORS requires opt-in and loopback on both sides", async () => {
  const local = client({ BLASTO_LOCAL_MODE: "true" });
  const preflight = (app, host, origin, incoming = host) =>
    app.fetch(new Request("http://" + host + "/api/admin/overview", {
      method: "OPTIONS",
      headers: {
        host: incoming, origin,
        "Access-Control-Request-Method": "PATCH",
        "Access-Control-Request-Headers": "content-type",
      },
    }));
  const origin = "http://localhost:5173";
  for (const host of ["localhost", "app.localhost", "127.0.0.1", "[::1]"]) {
    const res = await preflight(local, host, origin);
    assert.equal(res.status, 204);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.equal(res.headers.get("access-control-allow-credentials"), "true");
    assert.match(res.headers.get("access-control-allow-methods"), /PATCH/);
    assert.match(res.headers.get("access-control-allow-headers"), /content-type/i);
  }
  for (const args of [
    [client(), "localhost", origin],
    [local, "localhost.example", origin],
    [local, "localhost", origin, "public.example"],
    [local, "localhost", "http://localhost.example"],
    [local, "localhost", "null"],
  ]) {
    const res = await preflight(...args);
    assert.equal(res.status, 403);
    assert.equal(res.headers.has("access-control-allow-origin"), false);
  }
});

test("local HTTP preserves owner and check-in requirements", async () => {
  const local = client({ BLASTO_LOCAL_MODE: "true" });
  const origin = "http://ui.localhost:5173";
  let cookie = "";
  function request(path, body) {
    return local.fetch(new Request("http://localhost:8080/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { origin, cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
  }
  const denied = await request("admin/overview");
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("access-control-allow-origin"), origin);
  const setup = await request("auth/setup", user);
  assert.equal(setup.status, 200);
  const header = setup.headers.get("set-cookie");
  assert.match(header, /HttpOnly.*SameSite=Lax/);
  assert.doesNotMatch(header, /Secure/i);
  cookie = header.split(";")[0];
  const issued = await request("admin/licenses", { plan: "trial", email });
  const { license } = await issued.json();
  const result = await request("v1/licenses/checkin", { license_key: license.license_key });
  assert.equal(result.status, 503);
  const logout = await request("auth/logout", {});
  assert.doesNotMatch(logout.headers.get("set-cookie"), /Secure/i);
});

test("HTTP keeps Secure by default and on public hosts", async () => {
  for (const [host, env] of [
    ["localhost", {}],
    ["admin.example", { BLASTO_LOCAL_MODE: "true" }],
  ]) {
    const res = await client(env).fetch(new Request("http://" + host + "/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(user),
    }));
    assert.match(res.headers.get("set-cookie"), /; Secure/);
  }
});

test("signup v5 provider matches live discovery, request fields and responses", async () => {
  const { readFile } = await import("node:fs/promises");
  const spec = JSON.parse(await readFile(new URL("../spec/signup.blastospec", import.meta.url), "utf8"));
  const [provider] = spec.provides;
  assert.equal(provider.id, "admin.signup.v1");
  const { api, setup } = client();
  const discovery = await api(provider.discovery_endpoint.slice(5));
  for (const name of provider.capabilities) {
    assert.equal(discovery[name], true);
    assert.ok(discovery.capabilities.includes(name));
  }
  await setup();
  const { invite: { code } } = (await api("admin/invites", {})).data;
  const requests = {
    "/api/v1/invites/validate": { code },
    "/api/v1/invites/redeem": { code, email, username: "visitor", product: "vibe", tenant_id: "example" },
    "/api/v1/waitlist": { name: "Ana", email, company: "Studio", use_case: "Design", language: "es", source: "vibe" },
  };
  assert.deepEqual(provider.endpoints.map(e => e.path).sort(), Object.keys(requests).sort());
  for (const { method, path, auth, request_fields, response_fields } of provider.endpoints) {
    assert.equal(auth, path.endsWith("/redeem") ? "worker_token" : "none");
    assert.deepEqual(Object.keys(request_fields).sort(), Object.keys(requests[path]).sort());
    const reply = await api(path.slice(5), requests[path], 200, method);
    assert.equal(reply.ok, true);
    for (const key of provider.envelope.success_fields) assert.equal(typeof reply[key], response_fields[key].type);
  }
  const exhausted = await api("v1/invites/validate", { code }, 410);
  for (const key of provider.envelope.error_fields) assert.ok(Object.hasOwn(exhausted, key));
});

test("signup invite lifecycle, metadata privacy and redemption limits", async () => {
  const { api, setup, restart } = client();
  await setup();
  const flags = await api("capabilities");
  for (const key of ["invite_codes", "waitlist", "invite_only_signup"])
    assert.equal(flags[key], true);
  const validate = "v1/invites/validate";
  const redeem = "invites/redeem";
  const code = " custom ";
  for (const invalid of [" short ", "_ABCDEF", "ABC DEF", "A".repeat(65)])
    await api("admin/invites", { code: invalid }, 400);
  assert.equal((await api(validate, {}, 400)).error, "INVITE_REQUIRED");
  assert.equal((await api(redeem, { code }, 404)).error, "INVITE_INVALID");
  for (const max_uses of [0, -1, 1.5, "2"])
    await api("admin/invites", { max_uses }, 400);
  const { invite } = (await api("v1/admin/invites", { code })).data;
  assert.equal(invite.code, "CUSTOM");
  assert.equal(invite.max_uses, 1);
  await api("admin/invites", { code: "CUSTOM" }, 409);
  const path = "admin/invites/" + invite.id;
  await api(path, { max_uses: 2, note: "internal" }, 200, "PATCH");
  assert.deepEqual((await api(validate, { code })).data, {
    valid: true,
    invite: { id: invite.id, code: "CUSTOM", max_uses: 2, uses_count: 0,
      remaining_uses: 2, expires_at: null },
  });
  const metadata = { email, username: "visitor", product: "core", tenant_id: "example" };
  assert.equal((await api(redeem, { code, ...metadata })).data.invite.remaining_uses, 1);
  restart();
  assert.equal((await api("v1/invites/redeem", { code })).data.redeemed, true);
  for (const route of [validate, redeem])
    assert.equal((await api(route, { code }, 410)).error, "INVITE_EXHAUSTED");
  const [saved] = (await api("admin/invites")).data.invites;
  assert.equal(saved.redemptions.length, 2);
  assert.ok(saved.redemptions[0].redeemed_at);
  for (const [key, value] of Object.entries(metadata))
    assert.equal(saved.redemptions[0][key], value);
  await api(path, { max_uses: 1 }, 400, "PATCH");
  await api(path + "/revoke", {});
  assert.equal((await api(validate, { code }, 410)).error, "INVITE_REVOKED");
  const expired = (await api("admin/invites", { expires_at: "2000-01-01T00:00:00Z" })).data.invite;
  assert.equal((await api(redeem, { code: expired.code }, 410)).error, "INVITE_EXPIRED");
  await api("admin/invites/" + expired.id, undefined, 200, "DELETE");
  assert.equal((await api(redeem, { code: expired.code }, 410)).error, "INVITE_REVOKED");
});

function post(fetch, path, body, headers = {}) {
  return fetch(new Request("https://admin.blasto.dev/api/" + path, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  }));
}

test("signup CORS and service-only competing redemptions", async () => {
  const { api, setup, fetch } = client({ ALLOWED_ORIGINS: "https://a.example, https://b.example" });
  const allow = "Access-Control-Allow-Origin";
  for (const prefix of ["", "v1/"]) {
    for (const path of ["waitlist", "invites/redeem", "invites/validate"]) {
      for (const Origin of ["https://blasto.dev", "https://www.blasto.dev", "https://b.example", "https://bad.example"]) {
        const expected = path.endsWith("redeem") || Origin === "https://bad.example" ? null : Origin;
        const options = await fetch(new Request("https://admin.blasto.dev/api/" + prefix + path,
          { method: "OPTIONS", headers: { Origin } }));
        assert.equal(options.status, 204);
        const response = await post(fetch, prefix + path, {}, { Origin, ...serviceHeader });
        for (const res of [options, response]) {
          assert.equal(res.headers.get(allow), expected);
          if (expected) assert.equal(res.headers.get("Vary"), "Origin");
        }
      }
    }
    const path = prefix + "invites/redeem";
    const unavailable = client({ BLASTO_INVITE_SERVICE_SECRET: undefined });
    assert.equal((await unavailable.api(path, {}, 503)).error, "INVITE_SERVICE_UNAVAILABLE");
    for (const headers of [{}, { "X-Blasto-Service-Secret": "wrong" }]) {
      const res = await post(fetch, path, {}, headers);
      assert.equal(res.status, 401);
      assert.equal((await res.json()).error, "INVITE_SERVICE_UNAUTHORIZED");
    }
  }
  assert.equal((await post(fetch, "admin/invites", {}, { Origin: "https://blasto.dev" })).status, 403);
  await setup();
  const { code } = (await api("admin/invites", {})).data.invite;
  const responses = await Promise.all([1, 2].map(() =>
    post(fetch, "invites/redeem", { code }, { Authorization: "Bearer test-only" })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 410]);
  for (const res of responses) assert.equal(res.headers.get(allow), null);
});

test("signup limits persist across restarts and aliases", async () => {
  for (const [path, limit] of [["waitlist", 5], ["waitlist", 10], ["invites/validate", 30], ["invites/redeem", 60]]) {
    const { fetch, restart } = client();
    const body = i => path === "waitlist"
      ? { name: "Visitor", email: limit === 5 ? (i ? email : email.toUpperCase()) : i + email }
      : { code: "UNKNOWN" };
    for (let i = 0; i < limit; i++)
      assert.equal((await post(fetch, path, body(i), serviceHeader)).status, path === "waitlist" ? 200 : 404);
    restart();
    const res = await post(fetch, "v1/" + path, body(limit), serviceHeader);
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("Retry-After")) > 0);
    assert.equal((await res.json()).error, "RATE_LIMITED");
  }
});

test("waitlist alerts once per address and approval is idempotent", async () => {
  const { api, setup } = client();
  await api("waitlist", { name: " ", email }, 400);
  await api("waitlist", { name: "Visitor", email: "bad" }, 400);
  const body = { name: "Visitor", email: email.toUpperCase(), language: "es",
    company: "Example", use_case: "Demo", source: "Website" };
  const { request } = (await api("v1/waitlist", body)).data;
  assert.equal((await api("waitlist", { name: "Updated", email })).data.request.id, request.id);
  await setup();
  const { outbox } = await api("admin/outbox");
  assert.equal(outbox.length, 1);
  for (const mail of outbox) {
    assert.equal(mail.to, "hello@blasto.dev");
    assert.equal(mail.status, "outbox");
    for (const value of [request.id, email, "Example", "Demo", "Website", "Idioma: es"])
      assert.ok(mail.text.includes(value));
  }
  const { requests } = (await api("v1/admin/waitlist?status=pending")).data;
  assert.equal(requests.length, 1);
  assert.equal(requests[0].name, "Updated");
  const path = "admin/waitlist/" + request.id;
  const approval = (await api(path + "/approve", {})).data;
  assert.equal(approval.request.status, "approved");
  assert.equal(approval.request.invite_code, approval.invite.code);
  assert.equal(approval.invite.waitlist_id, request.id);
  assert.equal(approval.invite.max_uses, 1);
  assert.equal(approval.email_sent, false);
  assert.equal(approval.email_error, "The invite was saved, but the email could not be sent.");
  assert.match(approval.invite.code, /^BLASTO-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  assert.equal((await api(path + "/approve", {})).data.invite.id, approval.invite.id);
  assert.equal((await api("admin/waitlist?status=pending")).data.requests.length, 0);
  await api(path, { status: "archived", note: "done" }, 200, "PATCH");
  assert.equal((await api("admin/waitlist")).data.requests[0].note, "done");
  await api(path, undefined, 200, "DELETE");
  assert.deepEqual((await api("admin/waitlist")).data.requests, []);
  const fresh = (await api("waitlist", body)).data.request;
  assert.equal((await api("admin/outbox")).outbox.filter((mail) => mail.to === "hello@blasto.dev").length, 2);
  await api("admin/waitlist/" + fresh.id + "/approve", {});
  await api("waitlist", body);
  assert.equal((await api("admin/outbox")).outbox.filter((mail) => mail.to === "hello@blasto.dev").length, 2);
});

test("the owner can delete a waitlist entry in any status and the address can join again", async () => {
  const { api, setup, kv } = client();
  await setup();
  const join = async (address) => (await api("waitlist", { name: "Visitor", email: address })).data.request.id;
  const alerts = async () => (await api("admin/outbox")).outbox.filter((mail) => mail.to === "hello@blasto.dev").length;
  const statuses = ["pending", "approved", "declined", "archived"];
  const other = await join("other@example.org");
  for (const [i, status] of statuses.entries()) {
    const address = status + "@example.org";
    const path = (i % 2 ? "v1/" : "") + "admin/waitlist/";
    const id = await join(address);
    let invite;
    if (status === "approved") invite = (await api(path + id + "/approve", {})).data.invite;
    else if (status !== "pending") await api(path + id, { status }, 200, "PATCH");
    const entry = (await api("admin/waitlist")).data.requests.find((r) => r.id === id);
    assert.equal(entry.status, status);

    const audited = (await api("admin/audit")).audit.length;
    assert.deepEqual((await api(path + id, undefined, 200, "DELETE")).data, { deleted: true });
    const { audit } = await api("admin/audit");
    assert.equal(audit.length, audited + 1);
    assert.equal(audit.filter((row) => row.action === "waitChanged" && JSON.stringify(row).includes(id)).length,
      status === "pending" ? 1 : 2);
    assert.deepEqual((await api("admin/waitlist")).data.requests.map((r) => r.id), [other]);
    for (const key of ["waitlist:" + id, "pending-email:" + address, "waitlist-alerted:" + address])
      assert.equal(kv.get(key), undefined, key);
    assert.equal(kv.get("pending-email:other@example.org"), other);
    assert.equal((await api(path + id, undefined, 404, "DELETE")).error, "Not found");
    // An issued invite stays valid until the owner revokes it.
    if (invite) assert.equal((await api("invites/validate", { code: invite.code })).data.valid, true);

    const before = await alerts();
    const again = await join(address);
    assert.notEqual(again, id);
    assert.equal(await alerts(), before + 1);
    await api(path + again, undefined, 200, "DELETE");
  }
});

test("deleting a waitlist entry needs the owner session and a known ID", async () => {
  const { api, setup, fetch } = client();
  await setup();
  const { id } = (await api("waitlist", { name: "Visitor", email })).data.request;
  for (const prefix of ["", "v1/"]) {
    const path = prefix + "admin/waitlist/";
    for (const headers of [{}, { cookie: "blasto_session=unknown" }, serviceHeader]) {
      const res = await fetch(new Request("https://admin.blasto.dev/api/" + path + id, { method: "DELETE", headers }));
      assert.equal(res.status, 401);
    }
    const audited = (await api("admin/audit")).audit.length;
    assert.equal((await api(path + "unknown", undefined, 404, "DELETE")).error, "Not found");
    assert.equal((await api("admin/audit")).audit.length, audited);
  }
  await api("auth/logout", {});
  await api("admin/waitlist/" + id, undefined, 401, "DELETE");
  await api("auth/login", user);
  assert.deepEqual((await api("admin/waitlist")).data.requests.map((r) => r.id), [id]);
});

test("waitlist sends live alerts and preserves failed sends", async () => {
  const sent = [];
  const env = { EMAIL_FROM: "admin@blasto.dev", EMAIL: { async send(message) {
    sent.push(message);
    if (sent.length > 1) throw new Error("unavailable");
  } } };
  const { api, setup } = client(env);
  await setup();
  await api("waitlist", { name: "Visitor", email });
  assert.equal(sent[0].to, "hello@blasto.dev");
  assert.equal((await api("admin/outbox")).outbox.length, 0);
  env.WAITLIST_ALERT_EMAIL = "alerts@example.org";
  await api("waitlist", { name: "Visitor", email: "other@example.org" });
  const [failed] = (await api("admin/outbox")).outbox;
  assert.equal(failed.to, env.WAITLIST_ALERT_EMAIL);
  assert.equal(failed.status, "failed");
});

test("signup invite emails send the code and keep the invite if mail fails", async () => {
  const unconfigured = client();
  await unconfigured.setup();
  await unconfigured.api("admin/invites", { email: "bad" }, 400);
  const created = (await unconfigured.api("admin/invites", {
    email: " Guest@Example.org ",
    expires_in_days: 7,
  })).data;
  assert.equal(created.invite.email, "guest@example.org");
  assert.equal(created.email_sent, false);
  assert.equal(created.email_error, "The invite was saved, but the email could not be sent.");
  const queued = (await unconfigured.api("admin/outbox")).outbox.find((mail) => mail.to === "guest@example.org");
  assert.equal(queued.status, "outbox");
  assert.ok(queued.text.includes(created.invite.code));
  assert.ok(queued.text.includes("https://blasto.dev"));
  assert.ok(queued.text.includes("This invite expires on"));
  const silent = (await unconfigured.api("admin/invites", { code: "NOMAIL1" })).data;
  assert.equal(silent.email_sent, false);
  assert.equal(silent.email_error, undefined);
  assert.equal(silent.invite.email, undefined);

  const sent = [];
  const live = client({
    EMAIL_FROM: "admin@blasto.dev",
    EMAIL: { async send(message) { sent.push(message); } },
  });
  await live.setup();
  const mailed = (await live.api("admin/invites", { email: "live@example.org" })).data;
  assert.equal(mailed.email_sent, true);
  assert.equal(mailed.email_error, undefined);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "live@example.org");
  assert.equal(sent[0].subject, "Your Blasto invite code");
  assert.ok(sent[0].text.includes(mailed.invite.code));
  assert.ok(sent[0].text.includes("https://blasto.dev"));
  assert.equal((await live.api("admin/outbox")).outbox.length, 0);

  const failing = client({
    EMAIL_FROM: "admin@blasto.dev",
    EMAIL: { async send() { throw new Error("smtp secret=do-not-leak"); } },
  });
  await failing.setup();
  const kept = (await failing.api("admin/invites", { email: "fail@example.org" })).data;
  assert.equal(kept.invite.email, "fail@example.org");
  assert.equal(kept.email_sent, false);
  assert.equal(kept.email_error, "The invite was saved, but the email could not be sent.");
  assert.doesNotMatch(JSON.stringify(kept), /smtp secret|do-not-leak/);
  const failed = (await failing.api("admin/outbox")).outbox.find((mail) => mail.to === "fail@example.org");
  assert.equal(failed.status, "failed");
  assert.ok(failed.text.includes(kept.invite.code));
  assert.equal((await failing.api("admin/invites")).data.invites[0].id, kept.invite.id);
});

test("waitlist approval emails the invite in the requester language", async () => {
  const sent = [];
  const env = {
    EMAIL_FROM: "admin@blasto.dev",
    EMAIL: { async send(message) { sent.push(message); } },
  };
  const { api, setup } = client(env, "en");
  await setup();
  const { request } = (await api("waitlist", {
    name: "Visitor", email: "wait@example.org", language: "es",
  })).data;
  const approval = (await api("admin/waitlist/" + request.id + "/approve", {})).data;
  assert.equal(approval.email_sent, true);
  assert.equal(approval.invite.email, "wait@example.org");
  const inviteMail = sent.find((mail) => mail.to === "wait@example.org");
  assert.equal(inviteMail.subject, "Su código de invitación de Blasto");
  assert.ok(inviteMail.text.includes(approval.invite.code));
  assert.ok(inviteMail.text.includes("https://blasto.dev"));
  assert.ok(inviteMail.text.includes("Abra"));

  const queued = client();
  await queued.setup();
  const pending = (await queued.api("waitlist", {
    name: "Visitor", email: "queue@example.org", language: "en",
  })).data.request;
  const saved = (await queued.api("admin/waitlist/" + pending.id + "/approve", {})).data;
  assert.equal(saved.request.status, "approved");
  assert.equal(saved.email_sent, false);
  assert.equal(saved.email_error, "The invite was saved, but the email could not be sent.");
  const outbox = (await queued.api("admin/outbox")).outbox.find((mail) => mail.to === "queue@example.org");
  assert.ok(outbox.text.includes(saved.invite.code));
});

test("signup invite list paginates newest first with validated bounds", async () => {
  const { api, setup } = client();
  await setup();
  const created = [];
  for (let i = 1; i <= 26; i++) {
    created.push((await api("admin/invites", { code: "PAGE" + String(i).padStart(2, "0") })).data.invite);
  }
  const first = (await api("admin/invites")).data;
  assert.equal(first.invites.length, 25);
  assert.deepEqual(first.pagination, {
    page: 1, page_size: 25, total: 26, total_pages: 2, has_prev: false, has_next: true,
  });
  assert.equal(first.invites[0].id, created[25].id);
  assert.equal(first.invites[24].id, created[1].id);
  const second = (await api("admin/invites?page=2&page_size=25")).data;
  assert.equal(second.invites.length, 1);
  assert.equal(second.invites[0].id, created[0].id);
  assert.deepEqual(second.pagination, {
    page: 2, page_size: 25, total: 26, total_pages: 2, has_prev: true, has_next: false,
  });
  const limited = (await api("v1/admin/invites?page=2&limit=10")).data;
  assert.equal(limited.pagination.page_size, 10);
  assert.equal(limited.invites.length, 10);
  assert.equal(limited.invites[0].id, created[15].id);
  assert.equal((await api("admin/invites?page_size=10&limit=10")).data.pagination.page_size, 10);
  for (const query of [
    "page=0", "page=01", "page=x", "page=1.5", "page_size=0", "page_size=101",
    "limit=0", "page_size=10&limit=20",
  ])
    await api("admin/invites?" + query, undefined, 400);
});

test("annual invoices apply one term, preserve the key and enforce transitions", async () => {
  const { api, setup } = client();
  await setup();
  const { license } = await api("admin/licenses", { email, plan: "trial" });
  const base = "admin/invoices";
  const data = { tenant_id: license.tenant_id, license_id: license.id, amount_cents: 9900, payment_method: "po",
    issued_at: "2028-02-01T00:00:00Z", activation_mode: "on_contract_start", po_number: "PO 123" };
  const current = async () => (await api("admin/licenses")).licenses[0];
  const expiry = Date.parse(license.expires_at) + 365 * day;
  const { invoice } = await api(base, data);
  assert.match(invoice.invoice_number, /^INV-\d{4}-[A-Z0-9]{6}$/);
  assert.equal(invoice.due_at, "2028-03-02T00:00:00.000Z");
  assert.equal(Date.parse((await current()).expires_at), expiry);
  const path = base + "/" + invoice.id;
  assert.equal((await api(path)).invoice.po_number, "PO 123");
  const paid = (await api(path + "/mark-paid", { payment_reference: "ref" })).invoice;
  assert.equal(paid.status, "paid");
  assert.equal(paid.payment_reference, "ref");
  assert.equal(Date.parse((await current()).expires_at), expiry);
  assert.equal((await current()).license_key, license.license_key);
  for (const op of ["mark-paid", "void", "uncollectible"]) await api(path + "/" + op, {}, 409);
  assert.equal((await api(base + "?status=open")).invoices.length, 0);
  for (const bad of [{ amount_cents: 0 }, { amount_cents: 0.5 }, { amount_cents: "123" },
    { currency: "eur" }, { net_terms: "net_16" }, { due_at: "2028-02-31T00:00:00Z" },
    { payment_method: "cash" }, { hosted_invoice_url: "http://example.org" }, { invoice_number: "!!" }])
    await api(base, { ...data, ...bad }, 400);
  const second = (await api(base, { ...data, activation_mode: "on_payment" })).invoice;
  await api(base + "/" + second.id + "/uncollectible", {});
  assert.equal((await current()).license_status, "suspended_unpaid");
  await api(base + "/" + second.id + "/mark-paid", {}, 409);
  const third = (await api(base, { ...data, activation_mode: "on_payment" })).invoice;
  await api(base + "/" + third.id + "/mark-paid", {});
  assert.equal(Date.parse((await current()).expires_at), expiry + 365 * day);
  assert.equal((await current()).license_status, "active");
});

test("Stripe sync accepts a scoped bearer, merges metadata and ignores delayed events", async () => {
  const { api, setup, fetch } = client({ BLASTO_ADMIN_API_KEY: "fixture" });
  await setup();
  const { tenant } = await api("admin/tenants", { email });
  const base = "admin/invoices", sync = base + "/sync-stripe";
  const send = (path, data, key = "fixture") => fetch(new Request("https://admin.blasto.dev/api/" + path, {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(data),
  }));
  const input = { tenant_id: tenant.id, stripe_invoice_id: "in_1", status: "open", days_until_due: 45,
    amount_cents: 1200, hosted_invoice_url: "https://example.org/i" };
  assert.equal((await send(sync, input, "wrong")).status, 401);
  assert.equal((await send(base, input)).status, 401);
  const first = (await (await send(sync, input)).json()).invoice;
  assert.equal(first.net_terms, "net_45");
  const update = { stripe_invoice_id: input.stripe_invoice_id, status: "paid" };
  const paid = (await api(sync, update)).invoice;
  assert.equal(paid.id, first.id);
  assert.equal(paid.hosted_invoice_url, input.hosted_invoice_url);
  for (const status of ["open", "past_due", "void"]) {
    assert.deepEqual((await api(sync, { ...input, amount_cents: 12, status })).invoice, paid);
  }
  assert.equal((await api(base + "?stripe_invoice_id=in_1")).invoices.length, 1);
  await api(sync, { ...input, status: "bad" }, 400);
});

test("void and Stripe updates respect tenant ownership, grants and permanent revocation", async () => {
  const { api, setup } = client();
  await setup();
  const { license } = await api("admin/licenses", { email, plan: "trial" });
  const base = "admin/invoices", sync = base + "/sync-stripe";
  const current = async () => (await api("admin/licenses")).licenses[0];
  const data = { tenant_id: license.tenant_id, license_id: license.id, amount_cents: 200,
    payment_method: "ach", activation_mode: "on_contract_start", net_terms: "net_15" };
  const other = (await api("admin/tenants", { email: "other@example.org" })).tenant;
  await api(base, { ...data, tenant_id: other.id }, 400);
  await api(base, { ...data, tenant_id: "missing" }, 404);
  await api(base, { ...data, license_id: "missing" }, 404);
  await api(base + "/missing", undefined, 404);
  const first = (await api(base, data)).invoice;
  await api(base + "/" + first.id + "/void", {});
  assert.equal((await current()).license_status, "suspended_unpaid");
  await api(base + "/" + first.id + "/mark-paid", {}, 409);
  const stripe = { ...data, payment_method: "stripe_invoice", stripe_invoice_id: "in_sample", status: "open" };
  await api(sync, stripe);
  const expiry = (await current()).expires_at;
  for (const status of ["past_due", "paid", "paid"]) await api(sync, { ...stripe, status });
  assert.equal((await current()).expires_at, expiry);
  const covered = (await api(base, data)).invoice;
  await api(base + "/" + covered.id + "/void", {});
  assert.equal((await current()).license_status, "active");
  await api("admin/licenses/" + license.id + "/status", { status: "revoked" });
  const revoked = await current();
  const last = (await api(base, data)).invoice;
  await api(base + "/" + last.id + "/mark-paid", {});
  assert.equal((await current()).license_status, "revoked");
  assert.equal((await current()).expires_at, revoked.expires_at);
  const events = (await api("admin/audit")).audit.map(e => e.action);
  for (const action of ["create", "sync", "mark-paid", "void"]) assert.ok(events.includes("invoice." + action));
});

function cloudClient() {
  const env = { BLASTO_CLOUD_ENABLED: "true", BLASTO_CLOUD_CHECKOUT_ENABLED: "true", BLASTO_CLOUD_SERVICE_SECRET: "fixture-site",
    BLASTO_CLOUD_OPERATOR_SECRET: "fixture-operator", BLASTO_CLOUD_CLUSTERS: "a:1,b:1" };
  const c = client(env);
  const cloud = async (method, b, status = 200, secret = "fixture-site", extra = {}) => {
    const res = await c.fetch(new Request("https://admin.blasto.dev/api/v1/cloud/" + method, {
      method: "POST", headers: { "X-Blasto-Service-Secret": secret, "Content-Type": "application/json", ...extra },
      body: JSON.stringify(b),
    }));
    const result = await res.json();
    assert.equal(res.status, status, method + " " + (result.error ?? ""));
    return result;
  };
  const operator = (task, body, expected) => cloud(task, body, expected, "fixture-operator");
  return { ...c, env, cloud, operator };
}
const acme = { email: "a@example.org", owner_ref: "a".repeat(64), slug: "acme", name: "Ada", company: "Acme",
  interval: "trial", selection: "vibe", seats: 5, total_cents: 24300 };

test("scoped invites authenticate validation, count once and bind the owner and reservation", async () => {
  const { api, setup, cloud, fetch, kv, restart } = cloudClient();
  await setup();
  const { invite } = (await api("admin/invites", {})).data;
  const { code } = invite;
  const { id } = (await cloud("reserve", acme)).workspace;
  const headers = { ...serviceHeader, "X-Blasto-Cloud-Owner": acme.owner_ref };
  const body = { code, product: "website", tenant_id: id, email: acme.email };
  for (const action of ["validate", "redeem"]) {
    for (const variant of [
      { "X-Blasto-Cloud-Owner": acme.owner_ref },
      { ...headers, "Sec-Fetch-Mode": "cors" },
      { ...headers, Origin: "https://blasto.dev" },
    ]) {
      const response = await post(fetch, "v1/invites/" + action, body, variant);
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    }
  }
  const redeem = (data = body, proof = headers) => post(fetch, "invites/redeem", data, proof);
  assert.equal((await redeem({ ...body, email: "other@example.org" })).status, 404);
  assert.equal((await redeem({ ...body, tenant_id: "stale" })).status, 404);
  assert.equal((await redeem(body, { ...headers, "X-Blasto-Cloud-Owner": "b".repeat(64) })).status, 404);
  const claims = await Promise.all([redeem(), redeem()]);
  assert.deepEqual(claims.map(r => r.status), [200, 200]);
  restart();
  const replay = await post(fetch, "v1/invites/validate", { code }, headers);
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).data.invite.remaining_uses, 0);
  assert.equal((await redeem()).status, 200);
  assert.equal((await api("invites/validate", { code }, 410)).error, "INVITE_EXHAUSTED");
  assert.equal((await api("invites/redeem", body, 410)).error, "INVITE_EXHAUSTED");
  assert.equal(kv.get("cloud:" + id).invite_id, invite.id);
  const replacement = (await api("admin/invites", {})).data.invite;
  assert.equal((await redeem({ ...body, code: replacement.code })).status, 404);
  assert.equal(kv.get("invite:" + replacement.id).uses_count, 0);
  assert.equal(kv.get("invite:" + invite.id).uses_count, 1);
  assert.equal(kv.get("invite:" + invite.id).redemptions.length, 1);
  await api("admin/invites/" + invite.id + "/revoke", {});
  assert.equal((await (await redeem()).json()).error, "INVITE_REVOKED");
});

test("an expired reservation or invite cannot resume an unconfirmed redemption", async () => {
  const { api, setup, cloud, fetch, kv } = cloudClient();
  await setup();
  const { invite } = (await api("admin/invites", {})).data;
  const { id } = (await cloud("reserve", acme)).workspace;
  const redeem = () => post(fetch, "v1/invites/redeem", { code: invite.code, email: acme.email, tenant_id: id },
    { ...serviceHeader, "X-Blasto-Cloud-Owner": acme.owner_ref });
  assert.equal((await redeem()).status, 200);
  await api("admin/invites/" + invite.id, { expires_at: "2001-01-01T00:00:00Z" }, 200, "PATCH");
  assert.equal((await (await redeem()).json()).error, "INVITE_EXPIRED");
  await api("admin/invites/" + invite.id, { expires_at: null }, 200, "PATCH");
  kv.put("cloud:" + id, { ...kv.get("cloud:" + id), hold_until: 1 });
  assert.equal((await redeem()).status, 404);
  assert.equal(kv.get("invite:" + invite.id).uses_count, 1);
});

test("the Cloud contract keeps the dashboard and both service credentials separate", async () => {
  const { readFile } = await import("node:fs/promises");
  const spec = JSON.parse(await readFile(new URL("../spec/service.blastospec", import.meta.url), "utf8"));
  const surface = spec.provides.find(p => p.id === "admin.cloud.v1");
  const { api, cloud } = cloudClient();
  assert.equal(surface.api_version, "1");
  assert.equal(surface.endpoints.length, 9);
  for (const endpoint of surface.endpoints) {
    if (endpoint.path === "/api/admin/cloud") {
      assert.equal(endpoint.auth, "session");
      assert.equal(endpoint.method, "GET");
      await api("admin/cloud", undefined, 401);
      continue;
    }
    assert.equal(endpoint.auth, "worker_token");
    assert.equal(endpoint.method, "POST");
    assert.match(endpoint.path, /^\/api\/v1\/cloud\/[a-z]+$/);
    const operator = endpoint.notes.startsWith("Private operator");
    const name = endpoint.path.split("/").at(-1);
    await cloud(name, {}, 403, operator ? "fixture-site" : "fixture-operator");
    await cloud(name, {}, 403, operator ? "fixture-operator" : "fixture-site", { "Sec-Fetch-Mode": "cors" });
  }
});

test("Cloud uses catalog rates, additive hosting, proration and strict service boundaries", async () => {
  const { cloud, env, setup, api } = cloudClient();
  await cloud("quote", acme, 403, "fixture-operator");
  await cloud("quote", acme, 403, "fixture-site", { Origin: "https://admin.blasto.dev" });
  await cloud("quote", acme, 403, "");
  env.BLASTO_CLOUD_ENABLED = "false";
  await cloud("quote", acme, 503);
  assert.equal((await api("billing/catalog")).managed_cloud, undefined);
  env.BLASTO_CLOUD_ENABLED = "true";
  assert.equal((await api("billing/catalog")).managed_cloud, true);
  const { price } = await cloud("quote", acme);
  assert.deepEqual(price.hosting, { users: 5, base_cents: 1900, user_cents: 1000, total_cents: 6900 });
  assert.equal(price.software_cents, 17400);
  assert.equal(price.total_cents, 24300);
  assert.equal((await cloud("quote", { ...acme, interval: "annual" })).price.total_cents, 233280);
  assert.equal((await cloud("quote", { ...acme, interval: "annual" })).price.savings_cents, 58320);
  assert.equal((await cloud("quote", { ...acme, seats: 1 })).price.total_cents, 5800);
  for (const seats of [null, 0, -1, 1.5, "5", 101]) await cloud("quote", { ...acme, seats }, 400);
  for (const slug of ["", "a.b", "https://example.org", "admin", "-a", "a-", "É", "xn--foo", "a".repeat(64)])
    await cloud("reserve", { ...acme, slug }, 400);
  await cloud("reserve", { ...acme, domain: "outside.test" }, 400);
  await cloud("reserve", { ...acme, total_cents: 1 }, 409);
  await setup();
  const q = await api("admin/billing/quote", { hosting: "cloud", tier: "team", seats: 6, sku: "vibe",
    proration: { current_cents: 24300, remaining_days: 15, period_days: 30 } });
  assert.equal(q.total_cents, 27800);
  assert.equal(q.proration_cents, 1750);
  assert.equal((await api("admin/billing/quote", { sku: "vibe" })).total_cents, 2900);
});

test("Cloud holds are atomic and idempotent, and the last free slot moves to the next cluster", async () => {
  const { cloud, api, operator, kv, restart, setup } = cloudClient();
  const bob = { ...acme, email: "other@example.org", owner_ref: "b".repeat(64) };
  await api("admin/cloud", undefined, 401);
  const [first] = await Promise.all([cloud("reserve", acme), cloud("reserve", bob, 409)]);
  const { id, host } = first.workspace;
  assert.equal(host, "acme.core.blasto.dev");
  assert.equal((await cloud("reserve", acme)).workspace.id, id);
  const other = (await cloud("reserve", { ...bob, slug: "bravo" })).workspace;
  await cloud("reserve", { ...acme, email: "c@example.org", owner_ref: "c".repeat(64), slug: "charlie" }, 503);
  assert.equal(kv.get("cloud:" + id).cluster, "a");
  assert.equal(kv.get("cloud:" + other.id).cluster, "b");
  assert.notEqual(kv.get("cloud:" + id).bucket, kv.get("cloud:" + other.id).bucket);
  assert.notEqual(kv.get("cloud:" + id).database, kv.get("cloud:" + other.id).database);
  const confirm = { id, owner_ref: acme.owner_ref, total_cents: acme.total_cents };
  await cloud("confirm", { ...confirm, owner_ref: bob.owner_ref }, 409);
  const result = await cloud("confirm", confirm);
  restart();
  assert.equal((await cloud("confirm", confirm)).license.id, result.license.id);
  assert.equal([...kv.list({ prefix: "license:" })].length, 1);
  assert.equal(kv.get("license:" + result.license.id).entitlements.max_users, 5);
  await cloud("job", { id }, 403);
  await operator("job", { id: other.id }, 409);
  assert.equal((await operator("job", { id })).job.next, "database");
  assert.equal(JSON.stringify(await cloud("status", { id })).includes("license_key"), false);
  await setup();
  assert.equal((await api("admin/cloud")).workspaces.length, 2);
  await api("admin/tenants/" + id, {}, 409, "DELETE");
  await api("admin/tenants/" + id, { instance_urls: { core: "https://example.org" } }, 409, "PATCH");
});

test("an expired hold frees one slot without recycling the name of a queued customer", async () => {
  const { cloud, kv, restart } = cloudClient();
  const beta = { ...acme, slug: "beta", owner_ref: "b".repeat(64), email: "b@example.org" };
  const reserved = (await cloud("reserve", acme)).workspace;
  const queued = (await cloud("reserve", beta)).workspace;
  await cloud("confirm", { ...beta, id: queued.id });
  for (const { id } of [reserved, queued]) {
    const key = "cloud:" + id;
    kv.put(key, { ...kv.get(key), hold_until: 1 });
  }
  restart();
  const next = { ...acme, email: "c@example.org", owner_ref: "c".repeat(64) };
  await cloud("reserve", { ...next, slug: beta.slug }, 409);
  const replacement = (await cloud("reserve", next)).workspace;
  assert.notEqual(replacement.id, reserved.id);
  assert.equal(kv.get("cloud:" + replacement.id).cluster, "a");
  assert.equal(kv.get("cloud:" + reserved.id), undefined);
  assert.equal(kv.get("cloud:" + queued.id).stage, "queued");
  await cloud("confirm", { ...acme, id: reserved.id }, 404);
});

test("three placement budgets admit many workspaces and leave existing assignments pinned", async () => {
  const { cloud, kv, env, restart } = cloudClient();
  env.BLASTO_CLOUD_CLUSTERS = "a:20,b:0,c:30";
  const owner = i => ({ ...acme, slug: "client-" + i, email: "owner" + i + "@example.org",
    owner_ref: (i + 1).toString(16).padStart(64, "0") });
  const reserve = async i => (await cloud("reserve", owner(i))).workspace.id;
  const ids = await Promise.all(Array.from({ length: 50 }, (_, i) => reserve(i)));
  await cloud("reserve", owner(50), 503);
  env.BLASTO_CLOUD_CLUSTERS = "a:0,b:10,c:30";
  restart();
  ids.push(...await Promise.all(Array.from({ length: 10 }, (_, i) => reserve(i + 50))));
  await cloud("reserve", owner(60), 503);
  assert.equal(await reserve(0), ids[0]);
  const assigned = ids.map(id => kv.get("cloud:" + id));
  for (const key of ["database", "db_user", "bucket", "host"])
    assert.equal(new Set(assigned.map(row => row[key])).size, 60);
  for (const [cluster, count] of [["a", 20], ["b", 10], ["c", 30]])
    assert.equal(assigned.filter(w => w.cluster === cluster).length, count);
  assert.equal(assigned[0].cluster, "a");
  assert.equal(assigned[59].cluster, "b");
});

test("activation, move and rollback retain both identity and private files, including through a pause", async () => {
  const { env, cloud, operator, kv } = cloudClient();
  const { id } = (await cloud("reserve", acme)).workspace;
  const first = await cloud("confirm", { ...acme, id });
  const job = () => operator("job", { id }).then(r => r.job);
  const start = await job();
  env.BLASTO_CLOUD_ENABLED = "false";
  await operator("report", { id, stage: "active", revision: 2, verified: true }, 409);
  await operator("report", { id, stage: "database", revision: 1 }, 409);
  assert.equal(kv.get("tenant:" + id).instance_urls.core, undefined);
  for (const stage of ["database", "storage", "deployed", "active"]) {
    const { revision, next } = await job();
    assert.equal(next, stage);
    if (stage === "active") await operator("report", { id, stage, revision }, 409);
    await operator("report", { id, stage, revision, verified: true });
  }
  const active = kv.get("cloud:" + id);
  assert.equal((await cloud("status", { id })).workspace.available, true);
  assert.equal(Date.parse(kv.get("license:" + first.license.id).expires_at) - Date.parse(active.activated_at), 14 * day);
  assert.equal(kv.get("tenant:" + id).instance_urls.core, "https://acme.core.blasto.dev");
  for (const rollback of [true, false]) {
    const { revision } = await job();
    await operator("report", { id, revision, stage: "moving", destination: "b" });
    await operator("report", { id, revision: revision + 1, stage: "active", destination: "b", rollback, verified: true });
    assert.equal((await job()).cluster, rollback ? "a" : "b");
  }
  const end = await job();
  for (const key of ["host", "bucket", "database", "license_key"]) assert.equal(end[key], start[key]);
  assert.equal([...kv.list({ prefix: "outbox:" })].length, 1);
});

test("Cloud check-in signs only entitled origins and limits the owner claim to deployed setup", async () => {
  const { env, cloud, operator, api } = cloudClient();
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  env.LICENSE_ED25519_PRIVATE_KEY = Buffer.from(await crypto.subtle.exportKey("pkcs8", pair.privateKey)).toString("base64");
  env.LICENSE_ED25519_PUBLIC_KEY = Buffer.from(await crypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
  const { verifyManifest } = await import("../src/licensing.ts");
  const { id } = (await cloud("reserve", acme)).workspace;
  await cloud("confirm", { ...acme, id });
  const { job } = await operator("job", { id });
  assert.deepEqual(Object.keys(job.origins).sort(), ["command-center", "core", "vibe"]);
  const manifest = async () => {
    const { signed } = await api("v1/licenses/checkin", { license_key: job.license_key, tenant_id: id });
    return verifyManifest(signed, env.LICENSE_ED25519_PUBLIC_KEY);
  };
  assert.equal((await manifest()).entitlements.cloud_owner_sha256, undefined);
  let revision = job.revision;
  for (const stage of ["database", "storage", "deployed"]) await operator("report", { id, stage, revision: revision++ });
  const setup = await manifest();
  assert.deepEqual(setup.instance_urls, job.origins);
  assert.deepEqual(setup.entitlements.instance_urls, job.origins);
  assert.equal(setup.entitlements.cloud_owner_sha256, Buffer.from(
    await crypto.subtle.digest("SHA-256", Buffer.from(id + "\n" + acme.email))).toString("hex"));
  await operator("report", { id, stage: "active", verified: true, revision });
  assert.equal((await manifest()).entitlements.cloud_owner_sha256, undefined);
});

test("paid Cloud grants require the original subscription and never revive a revocation", async () => {
  const { cloud, operator, kv } = cloudClient();
  const order = { ...acme, interval: "monthly" };
  const { id } = (await cloud("reserve", order)).workspace;
  await cloud("confirm", { ...order, id }, 400);
  const subscription = "sub_acme";
  const { license } = await cloud("confirm", { ...order, id, subscription });
  await cloud("confirm", { ...order, id, subscription: "sub_other" }, 409);
  const bill = { id, subscription, total_cents: order.total_cents, period_end: Math.floor(Date.now() / 1000) + 40 * 86400, status: "active", created: 100 };
  await cloud("billing", { ...bill, subscription: "sub_other" }, 409);
  await cloud("billing", { ...bill, total_cents: 100 }, 409);
  await cloud("billing", { ...bill, created: 99, status: "suspended" });
  await operator("job", { id }, 409);
  await cloud("billing", { ...bill, created: 98 });
  assert.equal(kv.get("license:" + license.id).status, "suspended_unpaid");
  await cloud("billing", bill);
  assert.equal(kv.get("license:" + license.id).status, "active");
  await cloud("billing", { ...bill, created: 101, status: "revoked" });
  await cloud("billing", { ...bill, created: 102 });
  assert.equal(kv.get("license:" + license.id).status, "revoked");
});

async function activatedTrial(client) {
  const { cloud, operator } = client;
  const { id } = (await cloud("reserve", acme)).workspace;
  const first = await cloud("confirm", { ...acme, id });
  for (const stage of ["database", "storage", "deployed", "active"]) {
    const { job } = await operator("job", { id });
    await operator("report", { id, stage, revision: job.revision, verified: true });
  }
  return { id, license: first.license.id, job: (await operator("job", { id })).job };
}

test("trial conversion requires a private proof, preserves storage and grants exactly one subscription", async () => {
  const c = cloudClient(), { env, cloud, operator, kv } = c;
  const sent = [];
  env.EMAIL_FROM = "admin@blasto.dev";
  env.EMAIL = { async send(message) { sent.push(message); } };
  delete env.BLASTO_CLOUD_CHECKOUT_ENABLED;
  await cloud("reserve", { ...acme, interval: "monthly" }, 503);
  env.BLASTO_CLOUD_CHECKOUT_ENABLED = "true";
  const { id, license, job } = await activatedTrial(c);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, acme.email);
  const [, proof] = sent[0].text.match(/signup\/\?hosting=cloud&plan=vibe&slug=acme&seats=5#upgrade=([a-f0-9]{64})/);
  assert.ok(!JSON.stringify(kv.get("cloud:" + id)).includes(proof));
  assert.ok(!JSON.stringify(job).includes(proof));
  const order = { ...acme, interval: "monthly", upgrade_token: proof };
  const confirm = { id, owner_ref: acme.owner_ref, total_cents: acme.total_cents, subscription: "sub_upgrade" };
  await cloud("confirm", confirm, 400);
  for (const diff of [{ upgrade_token: "" }, { upgrade_token: "0".repeat(64) }, { email: "other@example.org" },
    { owner_ref: "e".repeat(64) }, { slug: "other" }, { seats: 6, total_cents: 27800 }, { interval: "trial" }])
    await cloud("reserve", { ...order, ...diff }, 409);
  const first = await cloud("reserve", order);
  assert.equal(first.workspace.stage, "upgrade");
  assert.equal(first.workspace.id, id);
  assert.deepEqual((await cloud("reserve", order)).workspace, first.workspace);
  await cloud("reserve", { ...order, interval: "annual", total_cents: 233280 }, 409);
  await operator("report", { id, revision: first.workspace.revision, stage: "moving", destination: "b" }, 409);
  assert.equal(kv.get("tenant:" + id).status, "trial");
  assert.equal(kv.get("license:" + license).plan, "trial");
  await cloud("confirm", { ...confirm, total_cents: 20 }, 409);
  await cloud("confirm", { ...confirm, owner_ref: "a" }, 409);
  const result = await cloud("confirm", confirm);
  assert.equal(result.workspace.available, true);
  assert.equal(result.workspace.stage, "active");
  assert.equal(result.license.id, license);
  assert.equal(kv.get("tenant:" + id).status, "active");
  assert.equal(kv.get("license:" + license).entitlements.max_users, 5);
  assert.equal(kv.get("cloud:" + id).upgrade_hash, undefined);
  assert.equal(kv.get("cloud:" + id).pending, undefined);
  assert.deepEqual(await cloud("confirm", confirm), result);
  await cloud("reserve", order, 409);
  await cloud("confirm", { ...confirm, subscription: "sub_other" }, 409);
  const current = (await operator("job", { id })).job;
  for (const field of ["id", "license_key", "host", "cluster", "database", "bucket", "origins"])
    assert.deepEqual(current[field], job[field]);
  assert.equal(sent.length, 1);
});

test("a failed welcome message never saves the private upgrade link to the outbox", async () => {
  const c = cloudClient();
  c.env.EMAIL_FROM = "admin@blasto.dev";
  c.env.EMAIL = { async send() { throw new Error("unavailable"); } };
  await c.setup();
  await activatedTrial(c);
  const [mail] = (await c.api("admin/outbox")).outbox;
  assert.match(mail.text, /acme\.core\.blasto\.dev\/#activate/);
  assert.doesNotMatch(JSON.stringify(mail), /#upgrade/);
});

test("seat orders require a current paid period, approval and matched operator settlement", async () => {
  const { cloud, operator, kv } = cloudClient();
  const order = { ...acme, interval: "monthly" };
  const { id } = (await cloud("reserve", order)).workspace;
  const subscription = "sub_studio", confirm = { ...order, id, subscription };
  const { license } = await cloud("confirm", confirm);
  const grant = () => kv.get("license:" + license.id);
  for (const stage of ["database", "storage", "deployed", "active"]) {
    const { job } = await operator("job", { id });
    await operator("report", { id, stage, revision: job.revision, verified: true });
  }
  const now = Math.floor(Date.now() / 1000), period_end = now + 15 * 86400;
  const preview = { id, action: "preview", seats: 6 };
  await cloud("seats", preview, 403);
  await operator("seats", preview, 409);
  await cloud("billing", { id, subscription, total_cents: 24300, created: now, status: "active", period_end });
  const { seats: offer } = await operator("seats", preview);
  assert.equal(offer.next.total_cents, 27800);
  assert.equal(offer.current.total_cents, 24300);
  const change = "d".repeat(32);
  const hold = { ...preview, action: "hold", change, revision: offer.revision, period_end,
    subscription, proration_date: now, proration_cents: 1750, due_cents: 1750, total_cents: 27800, customer_approved: true };
  for (const altered of [{ proration_date: now - 900 }, { due_cents: 1751 }, { revision: 0 }, { customer_approved: false },
    { period_end: period_end - 1 }, { total_cents: 1 }, { change: "unsafe" }, { subscription: "sub_other" }])
    await operator("seats", { ...hold, ...altered }, 409);
  const { seats: pending } = await operator("seats", hold);
  assert.equal(pending.pending.change, change);
  await operator("seats", preview, 409);
  await operator("report", { id, stage: "moving", revision: pending.revision, destination: "b" }, 409);
  const settle = { id, subscription, action: "apply", change, invoice: "in_first", total_cents: 27800, paid_cents: 1750,
    proration_cents: 1750, paid: true };
  for (const bad of [{ invoice: "" }, { paid_cents: 0 }, { change: "e".repeat(32) }, { paid: false }])
    await operator("seats", { ...settle, ...bad }, 409);
  assert.equal(grant().entitlements.max_users, 5);
  const key = grant().license_key;
  const applied = await operator("seats", settle);
  assert.equal(applied.seats.current.seats, 6);
  assert.deepEqual(await operator("seats", settle), applied);
  assert.equal(grant().entitlements.max_users, 6);
  assert.equal(grant().license_key, key);
  await cloud("confirm", confirm);
  await cloud("billing", { id, subscription, total_cents: 24300, created: now + 1, status: "active", period_end: period_end + 30 * 86400 }, 409);
  const less = { ...hold, revision: applied.seats.revision, change: "e".repeat(32), seats: 5, total_cents: 24300,
    proration_cents: -1750, due_cents: 0 };
  await operator("seats", less);
  const cancel = { id, subscription, action: "cancel", change: less.change, unchanged: true };
  await operator("seats", { ...cancel, unchanged: false }, 409);
  const canceled = await operator("seats", cancel);
  assert.equal(canceled.seats.current.seats, 6);
  const retry = { ...less, revision: canceled.seats.revision, change: "f".repeat(32) };
  await operator("seats", retry);
  await operator("seats", { ...settle, change: retry.change, total_cents: 24300, paid_cents: 0, proration_cents: -1750,
    invoice: "in_credit" });
  assert.equal(grant().entitlements.max_users, 5);
});

test("a paid commercial invoice records the Cloud payment without adding a second year to its grant", async () => {
  const { api, cloud, kv, setup } = cloudClient();
  await setup();
  const order = { ...acme, interval: "annual", invoice_days: 30, total_cents: 233280 };
  const { id } = (await cloud("reserve", order)).workspace;
  const subscription = "sub_invoice";
  const { license } = await cloud("confirm", { ...order, id, subscription });
  const end = Math.floor(Date.now() / 1000) + 365 * 86400;
  await cloud("billing", { id, subscription, total_cents: order.total_cents, period_end: end, status: "active", created: 101 });
  const payment = { tenant_id: id, license_id: license.id, stripe_subscription_id: subscription,
    stripe_invoice_id: "in_first", amount_cents: order.total_cents, status: "paid", days_until_due: 30 };
  const record = await api("admin/invoices/sync-stripe", payment);
  assert.equal(record.invoice.status, "paid");
  assert.equal(record.invoice.term_applied, false);
  assert.equal(Date.parse(kv.get("license:" + license.id).expires_at), end * 1000);
});
