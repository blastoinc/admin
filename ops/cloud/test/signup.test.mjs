// Optional cross-repository contract test. Run with the website checkout next
// to admin. Both services run in this process. No requests leave the fixture.
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomUUID, createHmac } from "node:crypto";
import { handleBillingApi } from "../../../../website/billing-api.mjs";

register("../../../scripts/loader.mjs", import.meta.url);
const { AdminDO } = await import("../../../src/index.ts");
const day = 86400;
const now = () => Math.floor(Date.now() / 1000);
const meta = form => Object.fromEntries(Object.entries(form)
  .filter(([name]) => name.startsWith("metadata[")).map(([name, value]) => [name.slice(9, -1), value]));
const trial = {
  invite_code: "CI-TEST", email: "test@example.org", name: "Ana", company: "Acme", selection: "vibe",
  seats: 5, total_cents: 24300, hosting: "cloud", slug: "Acme",
};

function local(t) {
  const site = {
    BLASTO_ADMIN_URL: "https://admin.example.org", BLASTO_INVITE_CODES: trial.invite_code,
    BLASTO_ADMIN_API_KEY: randomUUID(), IDENTITY_PEPPER: randomUUID(),
    TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: randomUUID(),
    STRIPE_SECRET_KEY: randomUUID(), STRIPE_WEBHOOK_SECRET: randomUUID(), BLASTO_CLOUD_ENABLED: "true",
    STRIPE_CLOUD_BASE_PRODUCT: "prod_base", STRIPE_CLOUD_USER_PRODUCT: "prod_user",
    BLASTO_CLOUD_SERVICE_SECRET: randomUUID(),
  };
  const sent = [], forms = [], records = new Map();
  const env = {
    BLASTO_CLOUD_ENABLED: "true", BLASTO_CLOUD_CHECKOUT_ENABLED: "true",
    BLASTO_CLOUD_SERVICE_SECRET: site.BLASTO_CLOUD_SERVICE_SECRET, BLASTO_CLOUD_OPERATOR_SECRET: randomUUID(),
    BLASTO_CLOUD_CLUSTERS: "a:1,b:5", BLASTO_ADMIN_API_KEY: site.BLASTO_ADMIN_API_KEY,
    EMAIL_FROM: "admin@blasto.dev", EMAIL: { async send(mail) { sent.push(mail); } },
  };
  const storage = {
    transactionSync: fn => fn(),
    kv: {
      get: k => structuredClone(records.get(k)), put: (k, v) => records.set(k, structuredClone(v)),
      delete: k => records.delete(k),
      list: ({ prefix }) => structuredClone([...records].filter(([k]) => k.startsWith(prefix)).reverse()),
    },
  };
  let pending = Promise.resolve(), session;
  const admin = new AdminDO({
    storage,
    blockConcurrencyWhile(fn) {
      const result = pending.then(fn);
      pending = result.then(() => {}, () => {});
      return result;
    },
  }, env);
  t.mock.method(globalThis, "fetch", async (url, params = {}) => {
    const { origin, pathname } = new URL(url);
    if (origin === site.BLASTO_ADMIN_URL) return admin.fetch(new Request(url, params));
    if (origin === "https://challenges.cloudflare.com" && pathname === "/turnstile/v0/siteverify")
      return Response.json({ success: true, hostname: "blasto.dev", action: new URLSearchParams(params.body).get("response") });
    if (origin !== "https://api.stripe.com") throw Error("unexpected fixture origin");
    forms.push(Object.fromEntries(new URLSearchParams(params.body)));
    const invoice = { id: "in_acme", status: "open", amount_due: 233280, currency: "usd" };
    switch (pathname) {
      case "/v1/checkout/sessions": return Response.json({ id: "cs_test_acme_local", url: "https://checkout.stripe.test/session" });
      case "/v1/checkout/sessions/cs_test_acme_local": return Response.json(session);
      case "/v1/customers": return Response.json({ id: "cus_acme" });
      case "/v1/products": return Response.json({ id: "prod_acme" });
      case "/v1/subscriptions": return Response.json({ id: "sub_invoice", latest_invoice: invoice });
      case "/v1/invoices/in_acme/send": return Response.json({ ...invoice,
        hosted_invoice_url: "https://invoice.stripe.test/order", due_date: now() + 30 * day });
      default: throw Error("unexpected fixture operation");
    }
  });
  async function call(path, body, status = 200) {
    const request = new Request("https://blasto.dev/api/" + path, body ? {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ "cf-turnstile-response": path.endsWith("/trial") ? "trial" : "signup", ...body }),
    } : {});
    const response = await handleBillingApi(request, site);
    assert.equal(response.status, status, path);
    return response.json();
  }
  async function operator(method, body) {
    const request = new Request(site.BLASTO_ADMIN_URL + "/api/v1/cloud/" + method, {
      method: "POST", body: JSON.stringify(body),
      headers: { "X-Blasto-Service-Secret": env.BLASTO_CLOUD_OPERATOR_SECRET, "Content-Type": "application/json" },
    });
    const result = await admin.fetch(request);
    assert.equal(result.status, 200, method);
    return result.json();
  }
  async function webhook(type, object, created = now()) {
    const raw = JSON.stringify({ id: randomUUID(), type, created, data: { object } });
    const timestamp = now();
    const signature = createHmac("sha256", site.STRIPE_WEBHOOK_SECRET).update(timestamp + "." + raw).digest("hex");
    const result = await handleBillingApi(new Request("https://blasto.dev/api/webhooks/stripe", {
      method: "POST", headers: { "Stripe-Signature": "t=" + timestamp + ",v1=" + signature }, body: raw,
    }), site);
    assert.equal(result.status, 200, type);
  }
  return { call, operator, webhook, job: async id => (await operator("job", { id })).job,
    records, sent, forms, setSession: data => { session = data; } };
}

test("trial activates once, then converts only for its owner in the original workspace", async t => {
  const { call, operator, job, webhook, records, sent, forms } = local(t);
  assert.equal((await call("billing/plans")).managed_cloud, true);
  const quote = await call("billing/cloud-quote?seats=5&selection=vibe&interval=trial");
  assert.equal(quote.price.total_cents, trial.total_cents);
  await call("signup/trial", { ...trial, slug: "acme.org" }, 400);
  await call("signup/trial", { ...trial, total_cents: 500 }, 409);
  const { id, host, receipt } = await call("signup/trial", trial, 201);
  assert.equal(host, "acme.core.blasto.dev");
  await call("signup/cloud-status", { id, receipt: "wrong" }, 404);
  const status = () => call("signup/cloud-status", { id, receipt });
  assert.equal((await status()).ready, false);
  assert.equal((await call("signup/trial", trial, 201)).id, id);
  for (const stage of ["database", "storage", "deployed", "active"]) {
    const { revision } = await job(id);
    await operator("report", { id, revision, stage, verified: true });
  }
  assert.equal((await status()).url, "https://acme.core.blasto.dev");
  const record = () => records.get("cloud:" + id);
  const grantId = record().license_id;
  const proof = sent.find(m => m.to === trial.email).text.match(/#upgrade=([0-9a-f]{64})/)[1];
  const upgrade = { ...trial, invite_code: undefined, upgrade_token: proof, interval: "annual", total_cents: 233280 };
  await call("billing/cloud-upgrade", { ...upgrade, upgrade_token: "0".repeat(64) }, 409);
  await call("billing/cloud-upgrade", { ...upgrade, email: "other@example.org" }, 409);
  const before = await job(id);
  assert.equal((await call("billing/cloud-upgrade", upgrade)).amount_cents, 233280);
  const form = forms.at(-1);
  assert.equal(form["metadata[cloud_id]"], id);
  assert.equal(form["metadata[cloud_upgrade]"], "true");
  assert.equal(form["line_items[2][quantity]"], "5");
  assert.equal(form["line_items[2][price_data][unit_amount]"], "9600");
  assert.ok(!JSON.stringify(form).includes(proof));
  const order = { id: "cs_test_acme_local", metadata: meta(form), customer_email: trial.email, payment_status: "paid",
    currency: "usd", amount_total: 233280, subscription: "sub_annual", status: "complete" };
  await webhook("checkout.session.completed", { ...order, payment_status: "unpaid" });
  assert.equal(record().price.interval, "trial");
  await webhook("checkout.session.async_payment_succeeded", order);
  await webhook("checkout.session.completed", order);
  assert.equal(record().license_id, grantId);
  assert.equal(record().price.interval, "annual");
  assert.equal(record().subscription, "sub_annual");
  assert.equal(record().pending, undefined);
  assert.equal(record().upgrade_hash, undefined);
  await call("billing/cloud-upgrade", upgrade, 409);
  const after = await job(id);
  for (const key of ["id", "license_key", "db_user", "bucket", "cluster", "database", "host"])
    assert.ok(before[key] === after[key], key);
  assert.equal((await status()).ready, true);
});

test("a second placement, monthly renewal, failure, recovery and one annual net invoice", async t => {
  const { call, forms, webhook, job, records, setSession } = local(t);
  const { id } = await call("signup/trial", trial, 201);
  assert.equal((await job(id)).cluster, "a");
  const email = "beta@example.org";
  const paid = await call("signup/checkout", { ...trial, email, slug: "beta", interval: "monthly" });
  assert.equal(paid.amount_cents, 24300);
  const form = forms.at(-1), metadata = meta(form);
  assert.equal(form["line_items[2][quantity]"], "5");
  assert.equal(form["line_items[0][price_data][unit_amount]"], "17400");
  const session = { metadata, id: "cs_test_acme_local", customer_email: email, payment_status: "paid", currency: "usd",
    amount_total: 24300, subscription: "sub_beta", status: "complete" };
  const date = now();
  await webhook("checkout.session.completed", { ...session, payment_status: "unpaid" });
  assert.equal(records.get("cloud:" + metadata.cloud_id).stage, "reserved");
  await webhook("checkout.session.completed", session);
  assert.equal((await job(metadata.cloud_id)).cluster, "b");
  setSession({ ...session, subscription: { id: "sub_beta", status: "active" } });
  const receipt = await call("signup/status?session_id=cs_test_acme_local");
  assert.equal(receipt.stage, "queued");
  const invoice = { id: "in_renewal", number: "INV-001", created: date, amount_due: 24300,
    parent: { subscription_details: { metadata: { ...metadata, invite_required: "true" }, subscription: "sub_beta" } },
    period_end: date + 31 * day, currency: "usd", amount_paid: 24300 };
  await webhook("invoice.paid", invoice, date + 10);
  const failed = { ...invoice, id: "in_failed", period_end: date + 61 * day };
  await webhook("invoice.payment_failed", failed, date + 20);
  const grant = () => records.get("license:" + records.get("cloud:" + metadata.cloud_id).license_id);
  assert.equal(grant().status, "suspended_unpaid");
  await webhook("invoice.payment_succeeded", failed, date + 24);
  assert.equal(grant().status, "active");
  assert.equal(Date.parse(grant().expires_at), failed.period_end * 1000);
  const ledger = () => [...records.keys()].filter(k => k.startsWith("invoice:")).length;
  assert.equal(ledger(), 0);
  const inv = await call("signup/invoice", { ...trial, email: "coastal@example.org", slug: "coastal",
    billing_cycle: "annual", total_cents: 233280 });
  const lines = forms.find(f => f["metadata[payment_mode]"] === "invoice");
  assert.equal(lines["items[2][quantity]"], "5");
  const details = meta(lines);
  const record = () => records.get("cloud:" + details.cloud_id);
  assert.equal(record().stage, "reserved");
  await webhook("invoice.paid", { ...invoice, id: inv.invoice_id, amount_due: 233280, amount_paid: 233280,
    due_date: date + 30 * day, period_end: date + 365 * day,
    parent: { subscription_details: { metadata: details, subscription: inv.subscription_id } } }, date + 11);
  assert.equal(record().stage, "queued");
  assert.equal(ledger(), 1);
  assert.equal(Date.parse(records.get("license:" + record().license_id).expires_at), (date + 365 * day) * 1000);
});
