import test from "node:test";
import assert from "node:assert/strict";
import { local, trial } from "./site.mjs";

const day = 86400;
const now = () => Math.floor(Date.now() / 1000);
const meta = form => Object.fromEntries(Object.entries(form)
  .filter(([name]) => name.startsWith("metadata[")).map(([name, value]) => [name.slice(9, -1), value]));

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
