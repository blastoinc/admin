// Private operator adapter. No account lookup by email, client-supplied URLs
// or unscoped Stripe searches. Every call is tied to one Admin subscription.
const version = "2026-12-16.endive";
const origin = "https://api.stripe.com/v1/";
const expanded = ["items.data.price.product", "latest_invoice"];
const amount = x => Number.isSafeInteger(x);
const requireMatch = ok => { if (!ok) throw Error("subscription review required"); };
const interval = price => price.interval === "annual" ? "year" : "month";

function subscription(data, offer, price, change) {
  const m = data.metadata;
  requireMatch(data.id === offer.subscription && data.status === "active" && data.currency === "usd" &&
    data.collection_method === "charge_automatically" && !data.cancel_at_period_end && !data.cancel_at &&
    !data.schedule && !data.pending_update && !data.pause_collection && !data.discounts?.length &&
    !data.automatic_tax?.enabled && !data.default_tax_rates?.length &&
    m?.hosting === "cloud" && m.cloud_id === offer.id && m.selection === price.selection &&
    m.interval === price.interval && m.cloud_users === String(price.seats) &&
    m.cloud_total === String(price.total_cents) && (!change || m.cloud_change === change) &&
    data.items?.data?.length === 3 && data.items.has_more === false && data.latest_invoice?.status === "paid");
  const { hosting } = price;
  const amounts = { software: price.software_cents, workspace: hosting.base_cents, user: hosting.user_cents };
  const items = new Map();
  for (const item of data.items.data) {
    const p = item.price, kind = p?.product?.metadata?.blasto_item;
    requireMatch(Object.hasOwn(amounts, kind) && !items.has(kind) && p.currency === "usd" &&
      p.unit_amount === amounts[kind] && item.quantity === (kind === "user" ? price.seats : 1) &&
      !item.discounts?.length && !item.tax_rates?.length && p.recurring?.interval === interval(price) &&
      p.recurring.interval_count === 1 && p.recurring.usage_type === "licensed" &&
      item.current_period_end === offer.period_end && item.current_period_start < offer.period_end &&
      /^si_[a-zA-Z0-9]+$/.test(item.id) && /^prod_[a-zA-Z0-9]+$/.test(p.product.id));
    items.set(kind, item);
  }
  return items;
}

function updateFields(items, offer, at, preview) {
  const form = new URLSearchParams();
  const field = (name, value) => form.set(preview ? "subscription_details[" + name + "]" : name, String(value));
  const item = (i, name, value) => form.set((preview ? "subscription_details[items]" : "items") + "[" + i + "]" + name, String(value));
  if (preview) form.set("subscription", offer.subscription);
  field("proration_date", at);
  field("proration_behavior", "always_invoice");
  // Keep the existing products and the unchanged base. Replace the combined
  // software price and update only the quantity on the Cloud user item.
  const software = items.get("software");
  item(0, "[id]", software.id);
  item(0, "[quantity]", 1);
  item(0, "[price_data][product]", software.price.product.id);
  item(0, "[price_data][currency]", "usd");
  item(0, "[price_data][recurring][interval]", interval(offer.next));
  item(0, "[price_data][unit_amount]", offer.next.software_cents);
  item(1, "[id]", items.get("user").id);
  item(1, "[quantity]", offer.next.seats);
  if (!preview) {
    field("payment_behavior", "error_if_incomplete");
    field("metadata[cloud_total]", offer.next.total_cents);
    field("metadata[cloud_users]", offer.next.seats);
    field("metadata[cloud_change]", offer.change);
    for (const expansion of expanded) form.append("expand[]", expansion);
  }
  return form;
}

function adjustment(invoice) {
  requireMatch(invoice?.currency === "usd" && invoice.lines?.has_more === false &&
    invoice.lines.data?.length > 0 && !invoice.total_discount_amounts?.length &&
    !invoice.total_taxes?.length && invoice.starting_balance === 0);
  let cents = 0;
  for (const line of invoice.lines.data) {
    // Reject pending items, discounts, unattributed adjustments and new terms.
    requireMatch(line.parent?.subscription_item_details?.proration === true &&
      amount(line.amount) && line.currency === "usd" && !line.discount_amounts?.length);
    cents += line.amount;
  }
  requireMatch(amount(cents) && invoice.total === cents && invoice.amount_due === Math.max(0, cents));
  return { proration_cents: cents, due_cents: invoice.amount_due };
}

export class Payments {
  constructor(key, transport = fetch) {
    if (!key?.trim()) throw Error("missing restricted billing credential");
    this.key = key;
    this.fetch = transport;
  }

  async request(path, form, change) {
    const response = await this.fetch(origin + path, {
      method: form ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { Authorization: "Bearer " + this.key, "Stripe-Version": version,
        ...(form && { "Content-Type": "application/x-www-form-urlencoded" }),
        ...(change && { "Idempotency-Key": "blasto-seats-" + change }) }, body: form,
    });
    if (response.status === 402 && change) return null;
    if (!response.ok) throw Error("billing response needs reconciliation");
    return response.json();
  }

  async read(offer) {
    requireMatch(/^sub_[a-zA-Z0-9]+$/.test(offer.subscription));
    const query = new URLSearchParams(expanded.map(value => ["expand[]", value]));
    return this.request("subscriptions/" + offer.subscription + "?" + query);
  }

  async preview(offer, at) {
    const items = subscription(await this.read(offer), offer, offer.current);
    requireMatch(at > 0 && at < offer.period_end &&
      [...items.values()].every(item => item.current_period_start <= at) &&
      offer.current.hosting.base_cents === offer.next.hosting.base_cents &&
      offer.current.hosting.user_cents === offer.next.hosting.user_cents &&
      offer.current.interval === offer.next.interval);
    const invoice = await this.request("invoices/create_preview", updateFields(items, offer, at, true));
    return adjustment(invoice);
  }

  async settle(offer) {
    const prior = await this.read(offer);
    let actual = prior;
    if (prior.metadata?.cloud_change !== offer.change) {
      // Never start a fresh charge from a stale approval. Later retries may
      // only reconcile a charge already recorded by the provider.
      const now = Math.floor(Date.now() / 1000);
      requireMatch(offer.proration_date <= now && offer.proration_date >= now - 600 && offer.period_end > now);
      const items = subscription(prior, offer, offer.current);
      actual = await this.request("subscriptions/" + offer.subscription,
        updateFields(items, offer, offer.proration_date, false), offer.change);
      if (!actual) {
        // An explicit 402 leaves the previous plan unchanged. Confirm that
        // fact with a fresh read before releasing the hold in Admin.
        subscription(await this.read(offer), offer, offer.current);
        return { action: "cancel", unchanged: true };
      }
    }
    subscription(actual, offer, offer.next, offer.change);
    const invoice = actual.latest_invoice, values = adjustment(invoice);
    requireMatch(/^in_[a-zA-Z0-9]+$/.test(invoice.id) && invoice.billing_reason === "subscription_update" &&
      invoice.amount_remaining === 0 && invoice.amount_paid === offer.due_cents &&
      values.proration_cents === offer.proration_cents && values.due_cents === offer.due_cents);
    return { action: "apply", paid: true, invoice: invoice.id, paid_cents: invoice.amount_paid,
      proration_cents: values.proration_cents, total_cents: offer.next.total_cents };
  }
}
