# Blasto billing policy

Blasto Core powers all three products. These are editable starting prices in USD. Use Billing & Bundles to change the catalog. All API prices are integer cents.

Annual billing takes 20% off. Each SKU inherits that discount from the policy unless it has an explicit override. Set the override to null to resume inheritance. Annual amounts are rounded to the nearest cent after multiplying the monthly price by 12 and applying the discount.

## Optional managed hosting

For [Blasto Cloud](CLOUD.md), the proposed pilot rate adds one $19 workspace charge plus $10 per paid human user each month. Count the owner once. Exclude outstanding invitations, bots, service accounts and Node workers. Apply the annual hosting policy once. Software promotions do not reduce the hosting lines. Customer-run deployments keep their existing prices. The calculator shows software, the base, user charges and the combined total.

Five Vibe users on Team cost $49 + 5 × $25 = $174 for software, plus $19 + 5 × $10 = $69 for Cloud. Total $243 per month or $2,332.80 per year at 20% off. A sixth person brings the monthly bill to $278. A change halfway through a 30-day period adds an estimated $17.50. The approved provider preview sets the final adjustment.

Use only the managed seat-change procedure for an existing Cloud subscription. A routine invoice record must never add an annual term to a managed license. The verified subscription period is authoritative.

## Solo

Flat prices for 1 user and 2 workers.

| SKU or bundle ID | Contents | Monthly | Annual |
| --- | --- | ---: | ---: |
| pulse | Blasto Pulse | $19 | $182.40 |
| vibe | Blasto Vibe | $29 | $278.40 |
| bots | Blasto Bots | $39 | $374.40 |
| builder | Pulse + Vibe | $39 | $374.40 |
| operations | Vibe + Bots | $55 | $528 |
| complete | Pulse + Vibe + Bots + Core | $69 | $662.40 |

Blasto Pulse helps teams research real-world problems. Core adds no separate charge. Select a bundle explicitly to receive its price.

A solo license defaults to 1 user, 2 workers, 1 bot, 5 projects and 10 GB, with AI features and without shared spaces.

## Team

Team covers 2 to 100 users. Add the platform fee, the seats and any worker packs.

| Item | Monthly | Annual |
| --- | ---: | ---: |
| Platform fee | $49 | $470.40 |
| Pulse seat | $15 | $144 |
| Vibe seat | $25 | $240 |
| Bots seat | $29 | $278.40 |
| Builder seat | $35 | $336 |
| Operations seat | $45 | $432 |
| Complete seat | $49 | $470.40 |
| Extra pack of 5 workers | $25 | $240 |

Each seat includes 2 workers. The catalog also lists 2 workers with the platform fee. Quotes count seat and pack workers only in `included_workers`. The `total_included_workers` field adds the platform workers to that count. Complete costs $294 a month for 5 seats, $539 for 10 and $1,029 for 20.

## Enterprise

Enterprise is an annual contract for the Complete bundle.

- $708 per seat per year, equivalent to $59 a month.
- Minimum of 25 seats, or $17,700 a year. Smaller teams pay for 25 seats.
- 2 workers per billed seat. Extra packs of 5 workers cost $240 a year.

| Billed seats | Volume discount on all seats |
| --- | ---: |
| 25 to 100 | None |
| 101 to 250 | 10% |
| 251 to 500 | 15% |
| 501 or more | 20% |

White-glove setup is a one-time fee outside the annual subscription. Promotions and proration do not change it.

| Setup | Fee | Scope |
| --- | ---: | --- |
| standard | $7,500 | Cloudflare stack install, AI and source control setup, Core SSO, user import, 2 trainings and 30 days of launch support |
| custom | $15,000 to $25,000 | Custom domain and network, hardened Docker or Node deployment, migration, custom guardrails and security review support |

For example, 25 seats with standard setup cost $25,200 in the first year.

## Custom bundles

Set `monthly_cents` for a fixed Solo price and `team_monthly_cents` for a fixed Team seat price. Null computes the price: sum the product prices for the interval, apply `bundle_discount_pct` and round again. Saving `bundle_discount_pct` without a price returns that price to null. A product without a Team price uses its Solo price per seat.

In the catalog, a bundle's `monthly_cents` is the price customers pay and `fixed_monthly_cents` is the stored Solo price, or null when the price is computed. The dashboard asks for prices in dollars and sends integer cents. Fixed-price fields stay hidden unless a bundle already has a fixed price or the operator opens **Set a fixed price**. Saving without changes keeps stored prices. Clear a price field to return that price to the computed one. A fixed price takes precedence over the bundle discount.

## Change Team and Enterprise terms

Choose **Edit Team & Enterprise** in Billing & Bundles, or PUT a partial update to `/api/admin/billing/tiers` with an owner session. Fields you leave out keep their value.

```json
{"team":{"platform_fee_monthly_cents":5900},"enterprise":{"min_seats":30,"setup_fees":{"standard":{"cents":800000}}}}
```

| Group | Editable fields |
| --- | --- |
| team | `min_seats`, `max_seats`, `platform_fee_monthly_cents`, `platform_included_workers`, `included_workers_per_seat`, `worker_pack_size`, `worker_pack_monthly_cents` |
| enterprise | `annual_seat_cents`, `min_seats`, `min_annual_cents`, `included_workers_per_seat`, `worker_pack_size`, `setup_fees.standard.cents`, `setup_fees.custom.min_cents`, `setup_fees.custom.max_cents` |

You can send `monthly_equivalent_cents` instead of `annual_seat_cents` for Enterprise. Admin keeps the two in step and rejects amounts that do not match. Annual Team amounts and the Enterprise worker pack price follow the Team monthly prices and the annual discount. Volume discounts and setup descriptions are read-only. Any other field inside `team` or `enterprise` returns 400 and nothing is saved. Changes persist across restarts and appear in the audit log. Seat prices belong to products and bundles.

## Quotes

POST JSON to `/api/admin/billing/quote` with an owner session. Choose one of `sku`, `products` (array) or `bundle_id`. The default interval is monthly. The following example previews an upgrade from Vibe halfway through a 30-day period.

```json
{"bundle_id":"builder","interval":"monthly","proration":{"current_cents":2900,"remaining_days":15,"period_days":30}}
```

The monthly total is 3900 cents. With automatic proration enabled, the additional amount due is 500 cents. The preview rounds the difference between the discounted new price and the current price multiplied by the remaining fraction of the period. Use matching intervals. Negative amounts represent credits. Missing preview data or disabled proration returns null.

Set `tier` to `solo`, `team` or `enterprise`. An omitted tier means solo. Team and Enterprise accept `seats` and `extra_worker_packs`. Enterprise rejects monthly billing and any product choice other than Complete. It accepts a `setup_tier` of `none`, `standard` or `custom`, and `setup_cents` within the custom range. The custom fee defaults to its minimum. `total_cents` excludes setup and `first_year_total_cents` includes it.

```json
{"tier":"enterprise","seats":25,"setup_tier":"standard"}
```

An optional `deal_code` applies one promotion after catalog discounts. Limit it to selected SKUs or bundles, or leave both lists empty. All selected SKUs must qualify. Only active, unexpired, unexhausted public promotions appear in discovery. Operators can quote private promotions.

| Type | Meaning of value |
| --- | --- |
| percent_off | Whole percent up to 100 |
| fixed_amount_off | Cents deducted with a zero floor |
| free_months | Months credited within the quoted interval, capped at that interval |
| trial_extension | Extra trial days |
| lifetime_free_comp | Zero price, value ignored |

Promotions do not stack on a bundle billed annually or on Enterprise. Such quotes return 400 unless one of these allows it:

- `override_stacking: true` on the quote, for a single operator decision
- `allow_stacking: true` on the deal
- `allow_promo_stacking_on_bundle_annual: true` in the policy

Promotions still apply to monthly bundles and to products billed annually without a bundle.

The pricing calculator in Billing & Bundles uses this API and updates as you type. For monthly billing it shows 12 payments as the first-year total and assumes that a promotion applies to every payment. Free months are deducted once.

Quotes have no side effects. Update a deal's redemptions_count when recording actual use. License invites use a separate counter incremented atomically at redemption. This service does not collect payments, issue refunds or run a subscription scheduler.

## Customer terms

- Trials start at 14 days. Operators can extend by 14 or 30 days. A free_comp grant lasts indefinitely unless timed.
- Paid licenses report a seven-day payment or offline grace deadline beyond expiry. Verification reports expired at expiry. Integrations can use grace_until for continuity. A suspended or revoked license gets no grace.
- Warn before charging overages. Show usage, rates and projected cost. Default rates are $15 per extra seat and $5 per extra worker. Never lock customers out mid-work for overages.
- Existing customers keep their current price for 12 months after a price change, then move to the current plans. `grandfathering_months` records this term. Operators apply it, because this service does not bill customers.
- Customers may cancel anytime and keep access through the period end. New annual plans have a 14-day no-questions-asked refund window.

PUT partial updates to `/api/admin/billing/policy`. Trial length, annual discount, grace days, proration, promotion stacking, grandfathering months, overage rates, period-end cancellation and refund days persist across restarts. Existing signed licenses retain their original dates and limits.

Signed check-ins enforce expiry immediately. The legacy grace_until field applies to v1 verification only. See [self-hosting](self-hosting.md) for offline deadlines and owner payment controls.

## Upgrade from v1 pricing

Schema version 3 upgrades saved billing data once, after taking a snapshot. Custom products, bundles, deals and policy values stay. The original bundles move to the rounded prices only if their discount, contents and product prices were never changed. Overage rates still at the old $5 and $2 defaults move to $15 and $5. Restoring an older snapshot remains safe because Admin upgrades v1 data whenever it reads it.

## Annual commercial invoices and purchase orders

In **Commercial Invoices**, select **New annual invoice**, choose a workspace and optionally a license, and enter the amount in dollars. Record the purchase order number when available. The payment method can be a Stripe invoice, wire, ACH, purchase order or check. Admin records payment and access changes. It does not collect funds or send an invoice to the customer.

Invoices open with Net 30 and activation on payment by default. Net 15, 30, 45 and 60 add that many 24-hour days to the issue timestamp. An explicit due date must be at or after issue. Invoice numbers are unique and generated when omitted.

- **Mark paid** records payment for a draft, open or past-due invoice. Add the payment reference for reconciliation. A linked license gains 365 days from the later of payment processing time and its current expiry.
- **At contract start** grants the same term when the invoice opens. Payment and repeated Stripe events cannot grant that term again.
- **Void** closes a draft, open or past-due invoice. If it granted access at contract start, Admin suspends the license unless another paid invoice covers it.
- **Mark uncollectible** closes an open or past-due invoice and suspends the linked license for nonpayment. A separate paid renewal can restore it.

Invoice actions retain the deployed license key and never restore a revoked license. The invoice, license update and audit event are saved together. Recovery snapshots include invoices, so rolling back to a snapshot from before invoicing removes later invoice records.

### Integration

Use the owner session for `/api/admin/invoices`. List by `tenant_id`, `status` or `stripe_invoice_id`. POST to create, GET by ID to inspect, and POST to the ID followed by `/mark-paid`, `/void` or `/uncollectible`. Writes return the saved `invoice`. Lists return `invoices` and form options.

Only POST `/api/admin/invoices/sync-stripe` also accepts a server bearer credential configured through `BLASTO_ADMIN_API_KEY`. Send normalized fields including `stripe_invoice_id` and `status`, plus `tenant_id` and `amount_cents` on first sync. Timestamps must include a time zone. Later syncs can update metadata, but cannot change the tenant, license or activation mode. Earlier states cannot replace paid, void or uncollectible, and an open event cannot reverse past due. Send trusted updates from an integration that has already processed the webhook delivery.
