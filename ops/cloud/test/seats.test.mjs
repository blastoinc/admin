import test from "node:test";
import assert from "node:assert/strict";
import { Payments } from "../stripe.mjs";
import { estimate, resize } from "../seats.mjs";
import { sample } from "./fixture.mjs";

// This transport simulates the three provider requests. It cannot reach Stripe.
function rig({ from = 5, to = 6, active = 5, decline = false, lose = false } = {}) {
  const now = Math.floor(Date.now() / 1000), end = now + 15 * 86400;
  const price = seats => ({ selection: "vibe", interval: "monthly", seats, products: ["core", "command-center", "vibe"],
    software_cents: 4900 + seats * 2500, total_cents: 6800 + seats * 3500,
    hosting: { users: seats, base_cents: 1900, user_cents: 1000, total_cents: 1900 + seats * 1000 } });
  const current = price(from), next = price(to);
  const job = { ...sample(current.products), stage: "active", revision: 6, price: current };
  const state = { id: job.id, revision: job.revision, period_end: end, current, subscription: "sub_studio" };
  const directory = { async seats(id, body) {
    assert.equal(id, job.id);
    if (body.action === "preview") return structuredClone({ ...state, next });
    if (body.action === "status") return structuredClone(state);
    if (body.action === "hold") {
      assert.equal(body.customer_approved, true);
      state.pending = { ...body, price: next };
    } else {
      assert.equal(state.pending.change, body.change);
      if (body.action === "apply") {
        assert.equal(body.paid, true);
        assert.equal(body.paid_cents, state.pending.due_cents);
        state.current = next;
      } else assert.equal(body.unchanged, true);
      state.settled = { outcome: body.action, change: body.change };
      delete state.pending;
    }
    state.revision++;
    return structuredClone(state);
  } };
  const product = (kind, unit_amount, quantity) => ({
    id: "si_" + kind, quantity, current_period_start: now - 15 * 86400, current_period_end: end,
    price: { currency: "usd", unit_amount, product: { id: "prod_" + kind, metadata: { blasto_item: kind } },
      recurring: { interval: "month", usage_type: "licensed", interval_count: 1 } },
  });
  const stripe = { id: state.subscription, currency: "usd", status: "active", collection_method: "charge_automatically",
    metadata: { hosting: "cloud", cloud_id: job.id, cloud_total: String(current.total_cents),
      selection: current.selection, interval: current.interval, cloud_users: String(from) },
    latest_invoice: { status: "paid", id: "in_original" },
    items: { has_more: false, data: [product("workspace", 1900, 1), product("user", 1000, from),
      product("software", current.software_cents, 1)] } };
  const delta = (next.total_cents - current.total_cents) / 2;
  const row = amount => ({ amount, currency: "usd", parent: { subscription_item_details: { proration: true } } });
  const invoice = { id: "in_adjusted", currency: "usd", total: delta, amount_due: Math.max(0, delta),
    starting_balance: 0, lines: { has_more: false, data: [row(-current.total_cents / 2), row(next.total_cents / 2)] } };
  const payments = new Payments("fixture", async (url, { method, headers, body, redirect }) => {
    assert.equal(redirect, "error");
    assert.equal(headers.Authorization, "Bearer fixture");
    assert.equal(headers["Stripe-Version"], "2026-12-16.endive");
    if (method === "GET") {
      assert.equal(new URL(url).pathname, "/v1/subscriptions/sub_studio");
      return Response.json(stripe);
    }
    const preview = url === "https://api.stripe.com/v1/invoices/create_preview";
    const field = key => body.get(preview ? "subscription_details[" + key + "]" : key);
    const item = key => body.get((preview ? "subscription_details[items]" : "items") + key);
    assert.equal(item("[0][id]"), "si_software");
    assert.equal(item("[0][price_data][unit_amount]"), String(next.software_cents));
    assert.equal(item("[1][id]"), "si_user");
    assert.equal(item("[1][quantity]"), String(to));
    assert.equal(item("[2][id]"), null);
    assert.equal(field("proration_behavior"), "always_invoice");
    if (preview) {
      assert.equal(body.get("subscription"), stripe.id);
      return Response.json(invoice);
    }
    assert.equal(url, "https://api.stripe.com/v1/subscriptions/sub_studio");
    assert.equal(field("payment_behavior"), "error_if_incomplete");
    assert.equal(field("proration_date"), String(state.pending.proration_date));
    assert.equal(headers["Idempotency-Key"], "blasto-seats-" + state.pending.change);
    assert.equal(state.ceiling, Math.min(from, to));
    state.updates = (state.updates || 0) + 1;
    if (decline) return new Response(null, { status: 402 });
    for (const field of ["cloud_total", "cloud_users", "cloud_change"])
      stripe.metadata[field] = body.get("metadata[" + field + "]");
    stripe.items.data[1].quantity = to;
    stripe.items.data[2].price.unit_amount = next.software_cents;
    stripe.latest_invoice = { ...invoice, status: "paid", billing_reason: "subscription_update",
      amount_paid: invoice.amount_due, amount_remaining: 0 };
    if (lose) throw Error("response lost");
    return Response.json(stripe);
  });
  const ctx = { job, payments, directory, count: async () => active,
    ceiling: async seats => { state.ceiling = seats; } };
  return { ctx, state, stripe, invoice, reload() { job.revision = state.revision; } };
}

test("sixth seat is quoted once, accepted for $17.50 and never charged a second time", async () => {
  const { ctx, state, reload } = rig();
  const quote = await estimate(ctx, 6);
  assert.equal(quote.current_cents, 24300);
  assert.equal(quote.total_cents, 27800);
  assert.equal(quote.due_cents, 1750);
  assert.doesNotMatch(JSON.stringify(quote), /sub_studio|owner@example|license_key/);
  assert.equal(state.updates, undefined);
  assert.equal((await resize(ctx, quote)).seats, 6);
  reload();
  assert.equal((await resize(ctx, quote)).seats, 6);
  assert.equal(state.updates, 1);
  assert.equal(state.ceiling, 6);
});

test("a drop in seats previews a credit and refuses active users above the proposed limit", async () => {
  const { ctx, state } = rig({ from: 6, to: 5 });
  const quote = await estimate(ctx, 5);
  assert.equal(quote.proration_cents, -1750);
  assert.equal(quote.due_cents, 0);
  assert.equal((await resize(ctx, quote)).seats, 5);
  assert.equal(state.ceiling, 5);
  const busy = rig({ from: 6, to: 5, active: 6 });
  await assert.rejects(estimate(busy.ctx, 5));
  const race = rig({ from: 6, to: 5 });
  const request = await estimate(race.ctx, 5);
  race.ctx.count = async () => race.state.ceiling ? 6 : 5;
  assert.equal((await resize(race.ctx, request)).outcome, "cancel");
  assert.equal(race.state.ceiling, 6);
  assert.equal(race.state.updates, undefined);
});

test("a declined payment leaves the old plan intact and an ambiguous provider response resumes by invoice", async () => {
  const failed = rig({ decline: true });
  const result = await resize(failed.ctx, await estimate(failed.ctx, 6));
  assert.deepEqual([result.outcome, result.seats, failed.state.ceiling], ["cancel", 5, 5]);
  const lost = rig({ lose: true });
  const quote = await estimate(lost.ctx, 6);
  await assert.rejects(resize(lost.ctx, quote), /response lost/);
  assert.equal(lost.state.current.seats, 5);
  lost.reload();
  assert.equal((await resize(lost.ctx, quote)).seats, 6);
  assert.equal(lost.state.updates, 1);
});

test("reject unapproved amounts, stale previews, unrelated invoice lines and foreign subscriptions", async () => {
  const { ctx, stripe, invoice, state } = rig();
  const initial = await estimate(ctx, 6);
  for (const patch of [{ total_cents: 1 }, { due_cents: 0 }, { proration_date: 1 }, { revision: 0 }, { id: "another" }])
    await assert.rejects(resize(ctx, { ...initial, ...patch }));
  invoice.lines.data[0].parent.subscription_item_details.proration = false;
  await assert.rejects(estimate(ctx, 6));
  invoice.lines.data[0].parent.subscription_item_details.proration = true;
  stripe.metadata.cloud_id = sample().id;
  await assert.rejects(estimate(ctx, 6));
  assert.equal(state.updates, undefined);
});
