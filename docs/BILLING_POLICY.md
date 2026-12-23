# Blasto billing policy

Blasto Core powers all three products. These are editable starting prices in USD. Use Billing & Bundles to change the catalog. All API prices are integer cents.

| SKU | Monthly | Annual |
| --- | ---: | ---: |
| Blasto Vibe | $29 | $278.40 |
| Blasto Bots | $39 | $374.40 |
| Blasto Pulse | $19 | $182.40 |

Blasto Pulse helps teams research real-world problems. Each SKU inherits the policy's 20% annual discount unless it has an explicit override. Set the override to null to resume inheritance. Annual amounts are rounded to the nearest cent after multiplying the monthly price by 12 and applying the discount.

| Bundle ID | Contents | Additional discount |
| --- | --- | ---: |
| builder | Blasto Pulse + Vibe | 10% |
| operations | Vibe + Bots | 15% |
| complete | Blasto Pulse + Vibe + Bots + Core | 25% |

Core adds no separate charge. Sum interval prices before applying the bundle discount and rounding again. Select the bundle explicitly to receive that discount.

## Quotes

POST JSON to `/api/admin/billing/quote` with an owner session. Choose one of `sku`, `products` (array) or `bundle_id`. The default interval is monthly. The following example previews an upgrade from Vibe halfway through a 30-day period.

```json
{"bundle_id":"builder","interval":"monthly","proration":{"current_cents":2900,"remaining_days":15,"period_days":30}}
```

The monthly total is 4320 cents. With automatic proration enabled, the additional amount due is 710 cents. The preview rounds the difference between the discounted new price and the current price multiplied by the remaining fraction of the period. Use matching intervals. Negative amounts represent credits. Missing preview data or disabled proration returns null.

An optional `deal_code` applies one promotion after catalog discounts. Limit it to selected SKUs or bundles, or leave both lists empty. All selected SKUs must qualify. Only active, unexpired, unexhausted public promotions appear in discovery. Operators can quote private promotions.

| Type | Meaning of value |
| --- | --- |
| percent_off | Whole percent up to 100 |
| fixed_amount_off | Cents deducted with a zero floor |
| free_months | Months credited within the quoted interval, capped at that interval |
| trial_extension | Extra trial days |
| lifetime_free_comp | Zero price, value ignored |

Quotes have no side effects. Update a deal's redemptions_count when recording actual use. License invites use a separate counter incremented atomically at redemption. This service does not collect payments, issue refunds or run a subscription scheduler.

## Customer terms

- Trials start at 14 days. Operators can extend by 14 or 30 days. A free_comp grant lasts indefinitely unless timed.
- Paid licenses report a seven-day payment or offline grace deadline beyond expiry. Verification reports expired at expiry. Integrations can use grace_until for continuity. A suspended or revoked license gets no grace.
- Warn before charging overages. Show usage, rates and projected cost. Default rates are $5 per extra seat and $2 per extra worker. Never lock customers out mid-work for overages.
- Customers may cancel anytime and keep access through the period end. New annual plans have a 14-day no-questions-asked refund window.

PUT partial updates to `/api/admin/billing/policy`. Trial length, annual discount, grace days, proration, overage rates, period-end cancellation and refund days persist across restarts. Existing signed licenses retain their original dates and limits.

Signed check-ins enforce expiry immediately. The legacy grace_until field applies to v1 verification only. See [self-hosting](self-hosting.md) for offline deadlines and owner payment controls.
