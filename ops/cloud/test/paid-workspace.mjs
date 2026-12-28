// Continue the local workspace rehearsal through a paid upgrade, two approved
// changes and renewal. Use the actual Checkout form as the subscription source.
// The injected transport handles every payment request inside this process.
import assert from "node:assert/strict";
import { Payments } from "../stripe.mjs";
import { estimate, resize } from "../seats.mjs";
import { trial } from "./site.mjs";

const day = 86400;

export async function checkBilling({ id, site, directory, status, count, database }) {
  const { call, job, records, forms, sent, webhook } = site;
  const now = Math.floor(Date.now() / 1000), end = now + 15 * day;
  const message = sent.find(m => m.to === trial.email);
  const token = message.text.match(/#upgrade=([0-9a-f]{64})/)[1];
  const quote = async seats => (await call("billing/cloud-quote?seats=" + seats +
    "&selection=complete&interval=monthly")).price;
  const original = await quote(5);
  assert.equal(original.total_cents, 36300);
  const licenseId = records.get("cloud:" + id).license_id;
  const license = () => records.get("license:" + licenseId);
  await call("billing/cloud-upgrade", { ...trial, selection: "complete", interval: "monthly",
    invite_code: undefined, upgrade_token: token, total_cents: original.total_cents });

  const form = forms.at(-1);
  const metadata = Object.fromEntries(Object.entries(form)
    .filter(([key]) => key.startsWith("metadata[")).map(([key, value]) => [key.slice(9, -1), value]));
  for (const key of ["cloud_id", "cloud_users", "cloud_total", "cloud_owner", "hosting", "selection", "interval"]) {
    assert.ok(metadata[key]);
    assert.equal(metadata[key], form["subscription_data[metadata][" + key + "]"]);
  }
  assert.equal(metadata.cloud_id, id);
  const subscription = "sub_studio";
  await webhook("checkout.session.completed", { metadata, subscription, id: "cs_test_acme_local",
    customer_email: trial.email, payment_status: "paid", currency: "usd", amount_total: original.total_cents,
    status: "complete" }, now);
  const invoice = { id: "in_start", number: "P-001", created: now, currency: "usd", total: original.total_cents,
    amount_due: original.total_cents, amount_paid: original.total_cents, parent: { subscription_details: { metadata, subscription } },
    period_end: end, billing_reason: "subscription_create" };
  await webhook("invoice.paid", invoice, now);
  assert.equal((await job(id)).price.interval, "monthly");
  assert.equal(license().entitlements.max_users, 5);
  assert.equal((await status()).ready, true);

  const items = ["software", "workspace", "user"].map((kind, index) => {
    const item = "line_items[" + index + "]", prefix = item + "[price_data]";
    assert.equal(form[prefix + "[product_data][metadata][blasto_item]"], kind);
    return { id: "si_" + kind, quantity: Number(form[item + "[quantity]"]),
      current_period_start: now - 15 * day, current_period_end: end,
      price: { currency: "usd", unit_amount: Number(form[prefix + "[unit_amount]"]),
        product: { id: "prod_" + kind, metadata: { blasto_item: kind } },
        recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } } };
  });
  assert.deepEqual(items.map(i => [i.quantity, i.price.unit_amount]), [[1, 29400], [1, 1900], [5, 1000]]);
  const state = { id: subscription, status: "active", currency: "usd", collection_method: "charge_automatically",
    metadata: { ...metadata }, latest_invoice: { id: invoice.id, status: "paid" }, items: { has_more: false, data: items } };
  let updates = 0;
  const payments = new Payments("offline", async (url, { method, body }) => {
    const endpoint = new URL(url);
    assert.equal(endpoint.origin, "https://api.stripe.com");
    if (method === "GET") {
      assert.equal(endpoint.pathname, "/v1/subscriptions/" + subscription);
      return Response.json(state);
    }
    const preview = endpoint.pathname === "/v1/invoices/create_preview";
    const get = key => body.get((preview ? "subscription_details[items]" : "items") + key);
    const software = Number(get("[0][price_data][unit_amount]")), seats = Number(get("[1][quantity]"));
    const oldTotal = Number(state.metadata.cloud_total);
    const newTotal = software + items[1].price.unit_amount + seats * items[2].price.unit_amount;
    const total = (newTotal - oldTotal) / 2;
    const line = amount => ({ amount, currency: "usd", parent: { subscription_item_details: { proration: true } } });
    const delta = { total, currency: "usd", starting_balance: 0, amount_due: Math.max(0, total),
      lines: { has_more: false, data: [line(-oldTotal / 2), line(newTotal / 2)] } };
    if (preview) return Response.json(delta);
    assert.equal(endpoint.pathname, "/v1/subscriptions/" + subscription);
    assert.equal(body.get("metadata[cloud_total]"), String(newTotal));
    items[0].price.unit_amount = software;
    items[2].quantity = seats;
    for (const key of ["cloud_total", "cloud_change", "cloud_users"]) state.metadata[key] = body.get("metadata[" + key + "]");
    state.latest_invoice = { ...delta, id: "in_update" + (++updates), amount_paid: delta.amount_due,
      status: "paid", amount_remaining: 0, billing_reason: "subscription_update",
      parent: { subscription_details: { metadata: { ...state.metadata }, subscription } } };
    await webhook("invoice.paid", state.latest_invoice, now + updates);
    return Response.json(state);
  });

  for (const [to, recurring, adjustment] of [[6, 42200, 2950], [5, 36300, -2950]]) {
    const current = await job(id);
    const context = { directory, job: current, payments, count: () => count(current), ceiling: n => database.ceiling(n) };
    const approved = await estimate(context, to);
    assert.equal(approved.total_cents, (await quote(to)).total_cents);
    assert.equal(approved.total_cents, recurring);
    assert.equal(approved.proration_cents, adjustment);
    assert.equal(approved.due_cents, Math.max(0, adjustment));
    assert.equal((await resize(context, approved)).seats, to);
    assert.equal(license().entitlements.max_users, to);
    assert.equal(Number((await database.open()).seat_limit), to);
    assert.equal((await resize({ ...context, job: await job(id) }, approved)).seats, to);
  }
  assert.equal(updates, 2);
  const amount = invoice.total + state.latest_invoice.total;
  const renewal = { ...invoice, id: "in_renew", parent: { subscription_details: { metadata: state.metadata, subscription } },
    period_end: end + 30 * day, billing_reason: "subscription_cycle", starting_balance: state.latest_invoice.total,
    ending_balance: 0, status: "paid", amount_remaining: 0, amount_due: amount, amount_paid: amount };
  await webhook("invoice.paid", renewal, now + 3);
  assert.equal(records.get("cloud:" + id).license_id, licenseId);
  assert.equal(Date.parse(license().expires_at), renewal.period_end * 1000);
  assert.equal((await status()).ready, true);
}
