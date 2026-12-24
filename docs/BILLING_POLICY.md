# Blasto billing policy

Blasto Core powers all three products. These are editable starting prices in USD. Use Billing & Bundles to change the catalog. All API prices are integer cents.

Annual billing takes 20% off. Each SKU inherits that discount from the policy unless it has an explicit override. Set the override to null to resume inheritance. Annual amounts are rounded to the nearest cent after multiplying the monthly price by 12 and applying the discount.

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

Each seat includes 2 workers. The catalog also lists 2 workers with the platform fee. Quotes count seat and pack workers only in `included_workers`. Complete costs $294 a month for 5 seats, $539 for 10 and $1,029 for 20.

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

Set `monthly_cents` for a fixed Solo price and `team_monthly_cents` for a fixed Team seat price. Null computes the price: sum the product prices for the interval, apply `bundle_discount_pct` and round again. Saving `bundle_discount_pct` without a price returns that price to null. The dashboard's bundle form always sends the percentage, so saving it replaces fixed prices with computed ones. A product without a Team price uses its Solo price per seat.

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
