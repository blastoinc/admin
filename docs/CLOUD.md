# Blasto Cloud operator guide

Blasto Cloud is the third way to run Blasto. A managed workspace starts at `https://CLIENT.core.blasto.dev`. Only Blasto supplies addresses. Cloudflare in the customer's account and on-premise installs keep their existing setup, billing and storage choices.

The pilot is off by default. The website takes orders and verifies payments. Admin owns the price, reservations, signed licenses and placement. A separate private operator processes one job at a time. No provisioning command runs from a customer browser, checkout redirect or CI.

## Scope and prices

Start with an invited Solo or Team customer. Count the owner and each additional paid person once across all apps. Pending invitations, service credentials and compute workers do not add hosting seats. A plan change requires explicit consent. Keep customer-run licenses and renewals unchanged.

| Vibe users | Software per month | Cloud base | Cloud users | Monthly total | Annual prepayment at 20% off |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | $29 | $19 | $10 | $58 | $556.80 |
| 2 | $99 | $19 | $20 | $138 | $1,324.80 |
| 5 | $174 | $19 | $50 | $243 | $2,332.80 |
| 6 | $199 | $19 | $60 | $278 | $2,668.80 |
| 10 | $299 | $19 | $100 | $418 | $4,012.80 |

USD pilot examples use the default Admin catalog. The hosting quote adds 1,900 cents per workspace and 1,000 cents per paid user. The annual policy applies once. The five-user annual saving is $583.20. Use Billing & Bundles to compare changes, including proration. A sixth Vibe user adds $35 per month, or $17.50 with 15 of 30 days left. The estimate is separate from payment. Keep the Stripe portal restricted to supported actions so that a changed quantity cannot bypass signed seat limits.

## Directory and authentication

Admin exposes `GET /api/admin/cloud` to the authenticated owner. It lists outstanding jobs and assigned clusters without credentials. Server operations under `/api/v1/cloud/` use JSON POST, the appropriate `X-Blasto-Service-Secret` header and no browser Origin or Sec-Fetch-Mode. All mutations use the same serialized storage and transaction boundary as the license.

| Caller | Action | Effect |
| --- | --- | --- |
| Website | `quote` | Calculates a trial, monthly or annual price in integer USD cents from product, interval and seats. |
| Website | `reserve` | Rechecks the approved total. Atomically claims the label, owner reference and a cluster slot, or verifies a trial conversion proof. |
| Website | `confirm` | After invite redemption for a trial or signed matching payment for a subscription, links one tenant and license. An upgrade keeps the original grant and storage. |
| Website | `billing` | Checks subscription, amount, event order and paid period. Payment failures can suspend access. Cancellation is terminal. |
| Website | `status` | Gives the website the current stage and whether access is available. The website checks a signed receipt or verified Checkout session. |
| Private operator | `seats` | Reviews a paid seat change, locks the agreed amount and reconciles the verified adjustment. |
| Private operator | `job` | Reads one workspace by immutable UUID, including the scoped deployment grant. Never log the response. |
| Private operator | `report` | Advances one stage at the expected revision. Opening or finishing a move requires verified sign-in or continuity checks. |

Untouched reservations expire after 25 hours. An annual invoice hold lasts through the net term plus seven days. Confirmed names stay assigned when a workspace expires or is suspended. Keep the owner HMAC key stable in the website. Reconcile delayed payments before reissuing an expired order.

The deployment goes through `queued → database → storage → deployed → active`. During `deployed` only, the signed entitlement carries a hash tied to this workspace and owner. Core also requires the operator's setup token. The temporary password is removed from the journal after verification. The owner receives an activation link and uses email recovery to set their own password. A trial starts its full term when the workspace opens. Eligible trials receive a separate private upgrade link. Admin retains only its hash. Never put that link in logs, the outbox or an operator report.

## Before accepting orders

1. Install the reviewed Admin, website, Core, app, shared UI, gateway and installer changes as one compatible release. Deploy Admin before switching the website to [managed invitation retries](SIGNUP.md#blasto-cloud). Keep a single authoritative Admin directory for validation, redemption and reservations. Keep the owner reference header and the invite service credential between the two servers. Configure production Ed25519 signing, verified transactional email on both Admin and Core, a dedicated invite service secret and a persistent billing store. Never enable local invite overrides.
2. Create two independent high-entropy Worker secrets. Share `BLASTO_CLOUD_SERVICE_SECRET` between this Admin and the website only. Share `BLASTO_CLOUD_OPERATOR_SECRET` between this Admin and the private operator only. Keep both off the customer Workers. Set `BLASTO_CLOUD_CLUSTERS` to a comma-separated set of placement budgets, for example `a:30,b:30`. The first configured placement with room wins. Set a degraded placement's budget to zero to stop new assignments. Existing assignments stay pinned.
3. Prepare only the app names needed by the selected plan. Blasto owns the zone, the proxied DNS records and active TLS certificates covering `*.core.blasto.dev`, `*.command.blasto.dev`, `*.vibe.blasto.dev`, `*.pulse.blasto.dev` and `*.bots.blasto.dev`. A first-level wildcard is insufficient. Use HTTPS redirects and a closed default route for unassigned labels. Each served address gets an exact Worker route. Core's only public entry is the safety gateway. Its service binding is private. Require fail-closed enforcement and the selected Workers AI safety backend.
4. Check quotas for Workers, routes, storage, databases, mail and AI. The [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/) apply across the account. A workspace uses one Hyperdrive configuration with caching disabled and one customer-specific login. Reserve capacity for both sides of a move. The operator reads all pages of Hyperdrive configurations, Worker routes, certificates and DNS records. If results are incomplete or inconsistent, reconcile the inventory and retry before changing any assignment. Sum the pool limits for each server and leave headroom for operators, backups and failover. Reduce the example budgets as needed. Monitor open sessions, CPU, replication lag, I/O, storage and tail latency. Start capacity review at 70% of the measured safe ceiling.
5. Open `BLASTO_CLOUD_ENABLED=true` on both services only when signups can be served. Enable subscriptions separately with `BLASTO_CLOUD_CHECKOUT_ENABLED=true` on Admin after configuring Stripe, webhook delivery and reconciliation on the website. Enable before activating any trial that should receive an upgrade link. Preserve checkout credentials, mail and the webhook endpoint if closing the pilot. Closing signup never deletes resources.

## Production database and connectivity

[aurora.yaml](../ops/cloud/aurora.yaml) describes one **production-only** Aurora MySQL 3 cluster. Use the reviewed release and instance class for the production region. Supply two existing private subnets and matching distinct zones in the same VPC. The template uses encryption, enforced TLS, a managed master password, 14-day backups, retention on replacement, deletion protection, one writer and one failover reader. The security group permits MySQL from the private operator and dedicated connector groups only. Never expose port 3306 publicly.

For each placement, attach two redundant Tunnel connectors in separate zones to the private network. Create a [Workers VPC TCP service for Hyperdrive](https://developers.cloudflare.com/hyperdrive/examples/connect-to-private-database-vpc/) with the exact cluster **writer endpoint**, MySQL, port 3306 and full TLS identity verification. Verify certificate trust for the active database CA. Keep reads that follow writes on the writer. A failover reader improves availability. An additional independent cluster supplies another writer for new customers.

Keep the master secret in the production secret manager. Supply short-lived access for a restricted private provisioner with the DDL, account management, grant and process visibility needed by [database.mjs](../ops/cloud/database.mjs). Run it only on the private network with the regional CA bundle. The customer login requires TLS and can only access its named tables, including a column-level update on the revision counter. No global permissions, operator credential, other customer database or cross-account file binding goes to any Worker. Each workspace gets one private R2 bucket derived from its UUID. Public R2 endpoints and custom bucket domains must be disabled.

## Reviewed packages and secrets

Use an isolated operator host with Node 22, a pinned Wrangler executable, the locked Admin dev dependencies for the MySQL adapter and a reviewed local stack-installer checkout. Use CI-built compiled `hyperdrive` package variants for Core, Command Center and each selected app. Do not deploy development trees or source maps.

The [gateway builder](../ops/cloud/prepare-gateway.mjs) applies the private patch to the pinned Apache-licensed Core Safety commit in a temporary directory and builds a package without publishing upstream. Use the pinned Blasto compiler. Put every package under its app ID, including `gateway`. Review and record the SHA-256 from `packageHash` before provisioning.

```sh
node ops/cloud/prepare-gateway.mjs /opt/blasto/core-safety /opt/blasto/cli/node_modules/.bin/wrangler /opt/blasto/release
node --input-type=module -e 'import {packageHash} from "./ops/cloud/deployment.mjs"; console.log(packageHash(process.argv[1]))' /opt/blasto/release/core
```

Copy [config.example.json](../ops/cloud/config.example.json) outside the repository. Replace every placeholder. List only provisioned clusters. Set the absolute Core migration path, the Ed25519 verification key, authorized email sender, reviewed package digests and a persistent, owner-only state directory with mode 0700. Protect the directory from concurrent hosts. All operators must use the same durable journal and lock domain.

Inject the operator secret, `CLOUDFLARE_API_TOKEN`, a separate 32-byte hexadecimal `BLASTO_CLOUD_STATE_KEY` and the database credential variables named in the config. Scope the Cloudflare token to the selected zone and account. It needs zone, certificate, HTTPS, DNS and private service reads, plus Workers, routes, R2 and Hyperdrive management. Worker secrets go through a temporary private file. No command line secrets or debug logging. Back up the authenticated encrypted journals and escrow their key separately. Never recreate a missing journal for a live workspace.

## Run and resume

The default command reads one production job and prints a redacted preview. The operator never runs in CI. Set `ID` to the UUID from Admin. Use the reviewed config path in `CONFIG`. Only the commands marked `--apply` can contact the provisioning providers.

```sh
node ops/cloud/run.mjs --id "$ID"
node ops/cloud/run.mjs --id "$ID" --config "$CONFIG" --apply
node ops/cloud/run.mjs --id "$ID" --to b
node ops/cloud/run.mjs --id "$ID" --config "$CONFIG" --to b --apply
```

- Verify the preview before applying. The operator checks TLS, DNS, ownership markers, private bindings, quotas and grants. It verifies Core discovery, storage, the owner and application sign-in before reporting the first activation.
- If stopped, resume with the same UUID, release, journal and secrets. Confirm no process is alive before clearing a stale lock. An ambiguous external creation, such as a bucket created before the journal write, requires ownership reconciliation. Never adopt or remove an unknown resource. Check that the welcome message arrived. Failed delivery does not store private proofs.
- Before a move, pause new jobs and drain background work. Reserve the new slot and bring all customer routes into maintenance. The operator locks the old login, sets the write fence, waits for connection pools to drain and compares ordered row counts and SHA-256 digests across both databases. Resume if active connections remain. The destination starts with a different login secret. File references stay in the same bucket. Check the object inventory and signed links against the protected backup.
- Before the destination can serve a write, use `node ops/cloud/run.mjs --id "$ID" --rollback --config "$CONFIG" --apply` to restore the original assignment. After the commit checkpoint, only forward recovery is allowed. Never point at a stale source. Keep the previous placement locked through the approved retention window. A later move must use a clean placement.
- To recover one workspace, restore the production database backup to an isolated recovery cluster, extract that customer's database only, reconcile file copies and repeat the fenced verification process. Set recovery targets, object backup cadence, storage allowances, export, refunds, legal holds and deletion review before extending the pilot. Suspension must preserve customer data.

## Local verification only

Never use AWS accounts, APIs, endpoints, credentials or cloud resources for tests. Do not invoke the production entry point. `npm test` uses simulated provider transports and disposable state. Run the two-server suite on two loopback-only, disposable MySQL 8.4 containers initialized with the same local test password, never an existing data directory. Supply `LOCAL_CLOUD_MYSQL_PASSWORD` from that isolated fixture. The suite uses throwaway databases, checks separate users and identical keys, blocks cross-customer reads, exercises fencing and verifies a retryable copy. Destroy the containers afterward.

```sh
LOCAL_CLOUD_MYSQL=3307,3308 LOCAL_CLOUD_SCHEMA=../core/migrations/managed/001_core.sql node --test ops/cloud/test/database.test.mjs
```

With the reviewed `website` checkout next to `admin`, run `npm run test:cloud-signup` on Node 22 or 24. This exercises both compiled applications in process. The test intercepts all fetches. It issues invitations through the local Admin owner session. It covers lost responses after redemption and confirmation, address and quote checks, signed receipts, activation, trial conversion, cluster overflow, monthly renewals and annual invoices. The email, payment and Turnstile providers are simulated.

For a full local rehearsal, keep the reviewed `website`, `core`, `vibe` and `stack-installer` checkouts beside `admin`. Use Node 22 with the locked Vibe development dependencies for Miniflare. Set `LOCAL_CLOUD_MYSQL_PASSWORD` as above. Point `LOCAL_CLOUD_PACKAGES` at an **offline test copy** of the six reviewed package directories. This fixture calculates digests from local inputs. Verify their origin before running it.

```sh
LOCAL_CLOUD_MYSQL=3307,3308 LOCAL_CLOUD_PACKAGES=/tmp/blasto-test-packages npm run test:cloud-workspace
```

The rehearsal runs signup, signed licensing, the private gateway, Core and all four companion APIs. It opens Command Center as the owner, verifies sign-in and converts the trial in place. It simulates adding a sixth person halfway through a month, returning to five, applying the credit at renewal and retrying the same approvals. It checks the signed seat limit and database ceiling, moves a populated database to the second server, starts with fresh Durable Objects and signs back in. Two workspace buckets hold different contents at the same key. The fixture intercepts outgoing requests, uses the local safety classifier and emulates provider operations. Miniflare's local database hop uses a disposable workspace login without TLS on loopback only. The separate database test keeps TLS enabled. Never reuse these containers or test credentials.

Use Miniflare for Worker and R2 tests and simulated Stripe signatures. Repeat gateway, HTTPS, database privileges, mail delivery and recovery checks during an approved production rollout. Local tests cannot establish actual Aurora behavior, certificate coverage, Tunnel reachability, live payment processing, quotas or failover times.

## Changing a paid headcount

Use this procedure for active managed subscriptions paid automatically by card. The command does not change products, interval or the hosting base. For a net-term contract, a negotiated price, a tax or discount adjustment, a customer balance, a pending change, an unpaid invoice or an unsupported payment method, stop for individual billing review. Do not edit Stripe quantity or signed limits separately.

1. Confirm the request with the billing owner. For reductions, have the owner deactivate any people above the proposed count. Use the same private operator host, original workspace journal and config. Inject a restricted `STRIPE_CLOUD_OPERATOR_KEY` that can read the subscription, expanded products and invoice, create an invoice preview and update that subscription. Keep it separate from signup and deployment credentials.
2. Run the preview. It reads the customer membership and current paid subscription and requests a [Stripe invoice preview](https://docs.stripe.com/api/invoices/create_preview). It does not update the subscription. The file contains the current and requested user counts, recurring totals, credit or amount due, currency, period, revision and proration instant. Protect it as a customer record.

```sh
umask 077
node ops/cloud/seat-order.mjs --id "$ID" --config "$CONFIG" --seats 6 > change.approved.json
```

3. Show the verified customer the recurring total, the immediate amount or credit and the renewal date. Record explicit approval of that exact quote. If more than ten minutes pass, preview again and obtain renewed approval. The following command can charge a saved payment method. Run it only against the same approved file.

```sh
node ops/cloud/seat-order.mjs --id "$ID" --config "$CONFIG" --apply --approved change.approved.json
```

4. The operator checks a second preview at the same instant, obtains a revision-locked hold, limits new user creation and recounts active people. The [subscription update](https://docs.stripe.com/api/subscriptions/update) changes the software price and the Cloud user quantity. It uses the unchanged period, `always_invoice`, `error_if_incomplete` and a stable idempotency key. A paid invoice with matching line totals settles the change. The signed grant retains its key. A confirmed decline leaves the original limit in place. Card authentication requiring additional steps needs a new customer-approved payment arrangement.
5. Reuse the same file after an interruption. If the provider recorded the change, the tool checks that invoice before updating the license. An uncertain result holds the smaller ceiling. Never generate a new charge to resolve uncertainty. If the quote expired before any change, verify unchanged provider state and no pending charge before clearing the hold through the private seats service. The procedure refuses stale approvals and unrelated adjustments. A mid-period invoice never resets the renewal date.
