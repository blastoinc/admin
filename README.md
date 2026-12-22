# Blasto Admin

Single-owner management panel for Blasto Core, Blasto Vibe, Blasto Bots and Blasto Pulse. One Cloudflare Worker serves the dashboard and forwards API requests to a single SQLite-backed AdminDO. It uses the synchronous key-value interface to SQLite, Web Crypto and no runtime dependencies.

With Node 20.19+ or 22 and Wrangler 4 on PATH, run `npm ci`, `npm run typecheck`, `npm test` and `npm run dev`. Open the local URL to create the owner. **Restrict production access before first setup.** See [Setup](docs/SETUP.md) for deployment, 2FA, email and key handling.

## Operator workflow

Grant a free license, start a trial, or select pro, team or enterprise in the grant form. Use the customer email to create or match a tenant. A free grant has no expiry by default. A trial defaults to 14 days and accepts a custom duration such as 30 days. Extend trials by 14 or 30 days, then distribute the updated key. Expiring Soon counts valid licenses expiring within seven days.

For invites, set the redemption limit and optional code expiry separately from the duration of the issued license. A valid redemption creates a signed key and records usage and an audit entry in one transaction. Use Settings for 2FA and email outbox inspection.

## API v1

See [service contract](spec/service.json). Use JSON for writes. Public discovery, verification and redemption are available under /api. Operator requests require a session cookie from /api/auth/setup or /api/auth/login.

Example POST body for /api/admin/licenses

```json
{
  "email": "operator@blasto.dev",
  "plan": "trial",
  "duration_days": 30,
  "entitlements": {"products":["core", "vibe", "bots", "pulse"],"max_workers":8,"shared_spaces":true},
  "send_email": false
}
```

Limits also include max_users, max_bots, max_projects, storage_gb and ai_features. Dates are ISO 8601. Audit and outbox views return up to 500 recent records. This implementation targets a small operator-managed catalog and scans collections in memory.

## Billing & Bundles

Edit product prices, bundles, promotions and billing rules from the dashboard. Check `GET /api/billing/catalog` for the public USD catalog. The [billing policy](docs/BILLING_POLICY.md) describes prices, overages, refunds, grace periods and the operator quote API. Blasto Pulse is the real-world problem research tool. All three commercial products run on Blasto Core.
