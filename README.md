# Blasto Admin

Single-owner management panel for Blasto Core, Blasto Vibe, Blasto Bots and Blasto Pulse. See the [commercial license](LICENSE).

## Install

The [Blasto stack installer](https://github.com/blastoinc/stack-installer) is the intended way to install Admin with the rest of the Blasto stack, from a window or from the command line. You need at most your domain name. You do not need technical knowledge, and you should never have to copy or paste keys.

1. Enter your domain if you have one.
2. Choose a database, or accept the recommended one.
   - **Hyperdrive with MySQL (recommended).** More reliable than D1.
   - **D1.** Supported and fine for many cases.
3. When installation finishes, open Admin and create your owner username and password.

The installer is being built to handle the technical setup. **It is still in development and has no release yet.** Until then, a developer can follow [manual setup](docs/SETUP.md#manual-setup-for-developers).

Blasto Node is a separate app. It adds computers to your stack as compute or as an AI worker. Admin does not need it.

## Development and manual setup

Admin runs on Cloudflare Workers with AdminDO. The [Node and Docker self-hosting guide](docs/self-hosting.md) covers SQLite, MySQL, PostgreSQL, object storage, SMTP and signed check-ins.

With Node 20.19+ or 22 and Wrangler 4 on PATH, run `npm ci`, `npm run typecheck`, `npm test` and `npm run dev`. Open the local URL to create the owner. For a manual deployment, run `npm run setup` to choose the database. **Restrict production access before first setup.** See [Setup](docs/SETUP.md) for deployment, 2FA, email and key handling.

### Database settings

These are the values behind the choice above.

| `BLASTO_DATABASE` | Database | Binding | Worker entry |
| --- | --- | --- | --- |
| `hyperdrive` | Hyperdrive with MySQL. **Recommended** because it is more reliable than D1. | `HYPERDRIVE` | `src/hyperdrive.ts` |
| `d1` | Cloudflare D1. Supported and fine for many cases. | `DB` | `src/index.ts` |
| Unset | Durable Object storage, as in earlier releases. | `ADMIN` | `src/index.ts` |

For a manual deployment, `npm run setup` writes them. Existing installations keep working without a choice. See [Database](docs/SETUP.md#database). Hyperdrive is a Cloudflare binding, so [self-hosted installations](docs/self-hosting.md#storage-and-mail) connect to MySQL directly with `STORAGE_BACKEND=mysql`.

## Blasto Language Worker

The Worker and Node server run the same checked-in `generated/blasto/program.wasm`. Ordinary installs, tests and Docker builds need no Blasto or Rust toolchain. Wrangler imports the module directly. Node reads the binary once at startup. Each invocation gets fresh WASI memory and arguments.

Business rules live in `blasto/`. TypeScript handles HTTP, storage, crypto, email, `Intl` formatting and page templates, and asks Blasto for each decision through `src/rules.ts`. For development, edit the module of the domain:

| Module | Rules |
| --- | --- |
| `routes.blasto`, `request.blasto` | API operations, discovery, origins, sizes, page policy, storage selection |
| `validation.blasto`, `language.blasto` | Input fields, languages, error messages, dates and relative times |
| `auth.blasto`, `sso.blasto`, `turnstile.blasto`, `limits.blasto` | Owner sign-in, Core sign-in, bot checks and rate limits |
| `licensing.blasto`, `recovery.blasto` | Plans, license status, check-ins, tenant access, component health and snapshots |
| `billing.blasto`, `catalog.blasto` | Quotes, default catalog, bundle prices, editable ranges, deals and proration |
| `signup.blasto`, `invite.blasto`, `pagination.blasto`, `mail.blasto` | Signup codes, waitlist, invite email, list pages and message layout |
| `installer.blasto`, `trust.blasto`, `switcher.blasto` | Installer sign-in and releases, Trust & Guardrails requests, app switcher |

Add assertions to `blasto/main.blasto`, which also dispatches commands by prefix. A program can hold 32 interfaces, so pass plain facts instead of adding one for each command.

Use Node 22 for the compiler’s WASI tests. Install [Blasto](https://github.com/blastoinc/blasto) and Rust with the WASI target. The build script uses `BLASTO_BIN` when set, otherwise `blasto` on PATH.

```sh
export PATH="$HOME/.cargo/bin:$PATH"
rustup target add wasm32-wasip1
npm ci
npm run test:blasto
npm run build:blasto
npx tsc --noEmit
npm test
python3 scripts/blastospec_coverage.py
wrangler dev --local
```

Open `/healthz` and `/api/capabilities` on the local URL, then sign in to try the Billing & Bundles calculator. Rebuild after each Blasto edit and commit the WASM binary alongside its sources.

## Operator workflow

Grant Blasto Free, a complimentary license, start a trial, or select solo, pro, team or enterprise in the grant form. Use the customer email to create or match a tenant. A Free or complimentary grant has no expiry by default. A trial defaults to 14 days and accepts a custom duration such as 30 days. Extend trials by 14 or 30 days, then distribute the updated key. When a trial expires, the customer keeps their data and returns to Free entitlements. Expiring Soon counts valid licenses expiring within seven days.

For invites, set the redemption limit and optional code expiry separately from the duration of the issued license. A valid redemption creates a signed key and records usage and an audit entry in one transaction. Use Settings for 2FA and email outbox inspection.

## API v1

See [service contract](spec/service.blastospec). Use JSON for writes. Public discovery, verification and redemption are available under /api. Operator requests require a session cookie from /api/auth/setup or /api/auth/login, or from [Blasto Core sign-in](docs/SETUP.md#optional-sign-in-with-blasto-core) when it is on.

Operators can call `GET /api/app-switcher` with an optional `?tenant_id=...`. The dashboard uses the sole tenant automatically. With several tenants it shows only deployment URLs for products on at least one eligible current license. Optional fallbacks are `COMMAND_CENTER_URL`, `CORE_URL` (or `BLASTO_CORE_URL`), `VIBE_URL`, `PULSE_URL` and `BOTS_URL`. Admin uses `ADMIN_PUBLIC_URL` or the request origin. Use HTTPS. Local mode permits HTTP on localhost and 127.0.0.1. On `*.dev.blasto.dev` missing URLs fall back to sibling `*.dev.blasto.dev` origins. On `*.blasto.dev`, localhost and other hosts they fall back to production `*.blasto.dev` origins. Every Admin page uses the shared 56px top bar from Blasto UI. Its nine-dot app switcher lists Command Center, Core, Vibe, Pulse, Bots and Admin, and on phones the menu button opens the same list. Signed-out pages and failed requests still show all six apps. Press Cmd/Ctrl+K to search by name or description.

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

Edit Free and Solo limits, Solo and Team per-seat prices, bundles, Team and Enterprise terms, promotions and billing rules from the dashboard. The page includes a live pricing calculator. Check `GET /api/billing/catalog` for the USD catalog (`pricing_version: 3`). The [billing policy](docs/BILLING_POLICY.md) describes the v3 Commercial-Freemium Hybrid catalog, overages, refunds, grace periods and the operator quote API. Public pricing remains unannounced until Chris says otherwise. Blasto Pulse is the real-world problem research tool. All three commercial products run on Blasto Core.

## Trust & Guardrails

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. Enforce is the default for Blasto Core. Shadow mode is available only as an explicit diagnostic setting. Check the gateway logs for the decision ID, category and action. For a `review` decision, check whether the policy allowed and logged the request or held it for human review.

[Connect Blasto Core](docs/SETUP.md#optional-blasto-core-connection) to review approvals and risk tiers, set daily and monthly hard limits, inspect usage alerts, and pause work by scope. Use the immutable Core log to search, export JSON or CSV, and undo eligible changes. Connector permissions, task leases, dry runs and circuit breakers are available when Core advertises them.

The owner dashboard checks Core v1 capabilities on demand. Older installations can continue using all existing Admin features. Core owns its audit history and enforcement. Admin snapshots and the local Audit Log cover Admin data only.

## Updates & Recovery

Blasto Admin applies append-only SQLite migrations on first use after startup. Each pending batch gets a pre-migration snapshot and runs in a synchronous transaction. Use Node 22.13+ for the SQLite integration tests. Node 20 runs the portable tests.

Create a snapshot after important changes. This makes it the last known good restore point. Rollback replaces tenants, licenses, billing (including deals), redeem codes and audit history. Changes after that snapshot are lost from the live data, including redemption counts. Owner credentials, sessions, signing material, email and migration history remain in place. Review issued licenses and code usage before resuming.

Three owner-reported crashes for one component within five minutes trigger safe mode and automatic rollback. When the live data differs, the engine saves an unverified copy before replacing it. The dashboard shows unknown health for external components without reports. It does not deploy releases. If recovery fails, inspect the snapshot list and restore a verified snapshot. Resolve the cause before choosing **Validate & Resume**. This rechecks migration checksums, applies pending steps and resets the watchdog.

The recovery API uses version `2026-12-22` and Unix millisecond timestamps. Public `GET /api/health` reports recovery state. The other new routes require the owner session. A `POST /api/migrations/run` with `{"dry_run":true}` validates pending SQL in a transaction that rolls back. Omitting `dry_run` applies the plan and resumes writes on success.

## Invite-only signup

Use Invite Codes to create and revoke signup access. Add a recipient email to send the code automatically. In Waitlist, approve a request to generate a code and email it in the requester language. Delete removes a request in any status after confirmation. It does not revoke an invite that was already issued. If mail is not configured or sending fails, the invite stays saved and the dashboard reports that the email was not sent. Configure EMAIL and EMAIL_FROM for live delivery. WAITLIST_ALERT_EMAIL defaults to hello@blasto.dev. Check Settings for queued or failed messages.

Core and product services must use the server-side BLASTO_INVITE_SERVICE_SECRET and require successful redemption before granting signup. See the [signup API contract](docs/SIGNUP.md) for caller configuration, CORS and error handling. Rate limit public submissions and invite attempts at the edge.
