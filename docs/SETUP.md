# Blasto Admin setup

## Install

Use the [Blasto stack installer](https://github.com/blastoinc/stack-installer). It is planned to run in a window or from the command line and to do the technical setup for you. **It is still in development and has no release yet.** Until then, ask a developer to follow [manual setup](#manual-setup-for-developers).

**What you need.** At most, your domain name. You should never have to copy or paste keys, connection details or IDs.

**Choosing a database.** Keep the recommended choice if you are unsure.

- **Hyperdrive with MySQL (recommended).** More reliable than D1.
- **D1.** Supported and fine for many cases.

**After installation.** Open Admin and create your owner username and a password of 12 to 256 characters. Do this right away, because the first person to finish this step becomes the owner. Admin has no password reset, so keep the password somewhere safe.

**Blasto Node is separate.** It adds computers to your stack as compute or as an AI worker. It does not install Admin, and Admin does not need it.

## Two-factor authentication

In Settings, choose Set up 2FA, enter the displayed secret in an authenticator and submit its current six-digit code. Store a backup of the secret securely. Changing 2FA invalidates other sessions. Disabling it requires a current code. Sessions last 12 hours. There is no password reset or second operator.

## Manual setup for developers

Everything below is for developers, and for the installer that automates it. For each install, the installer needs to do the following without showing any value to the user:

1. Create the MySQL database and its Hyperdrive configuration, or the D1 database.
2. Run `npm run setup -- --database hyperdrive|d1 --id ID`. See [Database](#database).
3. Set `ADMIN_PUBLIC_URL` from the user's domain, then generate and store the secrets. Blasto services that redeem signup invites need the same `BLASTO_INVITE_SERVICE_SECRET`.
4. Restrict access until the owner exists, then deploy. See [Production](#production).

### Local development

Use Node 20.19+ or 22. Install Wrangler 4 separately and make its executable available on PATH. The project has three development dependencies and no runtime packages.

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run typecheck
npm test
npm run dev
```

Open the local URL printed by Wrangler. The first visitor creates the single owner with a username and a 12-256 character password. Local data persists in Wrangler's state directory. Production uses a separate SQLite-backed Durable Object.

### Database

`npm run setup` chooses where Admin keeps its records. Setup recommends Hyperdrive with MySQL because it is more reliable than D1. D1 is supported and fine for many cases. The choice is saved in wrangler.jsonc and takes effect on the next deployment.

```sh
npm run setup
npm run setup -- --database hyperdrive --id HYPERDRIVE_CONFIG_ID
npm run setup -- --database d1 --id D1_DATABASE_ID
```

| Key in wrangler.jsonc | Hyperdrive with MySQL | D1 |
| --- | --- | --- |
| `vars.BLASTO_DATABASE` | `hyperdrive` | `d1` |
| Binding | `hyperdrive` entry named `HYPERDRIVE` | `d1_databases` entry named `DB` |
| `main` | `src/hyperdrive.ts` | `src/index.ts` |
| `compatibility_flags` | includes `nodejs_compat` | not required |

Create the resource first with the command that setup prints. Keep `--caching-disabled` for Hyperdrive, because its default cache returns reads that are up to a minute old. The MySQL password stays in Hyperdrive. The IDs in wrangler.jsonc are not credentials. Use MySQL 8.0 or later and a dedicated database per installation. Allow packets of at least 16 MB (`max_allowed_packet`).

Admin creates `blasto_admin_records` and `blasto_admin_meta` on first use. If the MySQL user cannot create tables, create them first with the statements in [mysql.ts](../src/adapters/mysql.ts).

**How it works.** AdminDO still handles every request in order and keeps a working copy. The chosen database holds the committed records. Each request checks the database revision first and succeeds only after its changes are committed there. If the database is unreachable, requests return 503 `DATABASE_UNAVAILABLE`. If the choice has no matching binding or entry, they return 503 `DATABASE_NOT_CONFIGURED` instead of using another store.

**Existing installations.** Leave `BLASTO_DATABASE` unset to keep using Durable Object storage. To move, run setup and deploy. The first request copies all records into an empty database, including the owner, licenses, audit history and snapshots. Moving between D1 and MySQL works the same way. Take a recovery snapshot first. A database that already belongs to another installation is refused with 503 `DATABASE_MISMATCH`.

**Going back.** The Durable Object keeps a complete copy up to the last request. Remove `BLASTO_DATABASE` and set `main` to `src/index.ts` to use it again. Changes made after that do not reach the old database, so use an empty one if you switch again.

For local development `npm run dev` provides D1. For Hyperdrive, set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in your shell to a local `mysql://` URL.

### Production

1. Authenticate Wrangler with the intended Cloudflare account. Choose a [database](#database). Review the bindings and v1 migration in wrangler.jsonc.
2. Restrict first access to the owner before publishing. For example, protect the setup route and panel with Cloudflare Access and disable or cover alternate Worker hostnames. The first successful setup request claims the deployment. Keep discovery, verification and redemption reachable by authorized integrations.
3. Set ADMIN_PUBLIC_URL to the HTTPS panel origin. If using offline verification, provision a strong random shared secret using `wrangler secret put LICENSE_SIGNING_SECRET`. With no configured value the object generates and stores its own key. There is no public key export. Changing signing secrets invalidates existing keys.
4. For live email, enable the commented EMAIL binding and set EMAIL_FROM to a verified sender. Leave EMAIL unbound during development. Send requests with `send_email: true` to opt in. Inspect the delivery field for sent, outbox or failed. Stored messages contain keys and codes. Failed delivery does not undo grants, and there is no automatic retry.
5. Run `npm run deploy`, complete owner setup immediately and test sign-out, sign-in and 2FA. Configure edge rate limits on public endpoints. Keep stored state, secrets and outbox data private.

### Blasto Free

Trusted backends issue Blasto Free after SMS verification. Set `wrangler secret put BLASTO_FREE_SERVICE_SECRET` and `wrangler secret put MACHINE_PEPPER`, then send `X-Blasto-Service-Secret` or `Authorization: Bearer` from the backend. Browser requests are refused. Each email and phone can claim Blasto Free once. A computer can hold one Blasto Free grant. The same account can register that computer again. Moving the grant to a different computer is allowed once every 90 days.

### Signup integration

Run `wrangler secret put BLASTO_INVITE_SERVICE_SECRET` and provision the same secret in trusted calling services. For local use keep it in .dev.vars. Redemption returns 503 until configured. Keep credentials out of browser bundles and logs. Set ALLOWED_ORIGINS to comma-separated additional exact origins for waitlist and validation only. See [signup requirements](SIGNUP.md).

### Installer sign-in

Only Blasto Inc needs this. It lets customers sign in from the [Blasto stack installer](https://github.com/blastoinc/stack-installer) and download their release. It stays off until it is configured. See [Installer sign-in](INSTALLER.md).

### Optional Cloudflare Turnstile

Turnstile stays off unless you configure it. Leave both keys unset if you do not want a bot check on the owner login, owner setup and installer device pages.

This part is for developers. Create a Turnstile widget for the Admin hostname, then set both keys. The site key is public. Store the secret with Wrangler and never commit it.

| Setting | Value |
| --- | --- |
| `TURNSTILE_SITE_KEY` | Public site key. Put it in Wrangler vars or `.dev.vars`. |
| `TURNSTILE_SECRET_KEY` | Secret key. Store it with `wrangler secret put TURNSTILE_SECRET_KEY`. |
| `TURNSTILE_REQUIRED` | Optional. Set `"true"` to require Turnstile even before both keys are present. Partial configuration then fails closed. |

When both keys are set, Admin shows the widget on `/` login and setup and on `/device` email and code forms. The server checks `cf-turnstile-response` with Cloudflare before those actions. Waitlist, invite validation, invite redemption, Core sign-in and bearer installer calls stay unchanged.

## Optional sign-in with Blasto Core

Admin can use the accounts of your Blasto Core instead of its own owner account. Everyone who opens Admin then signs in with Blasto Core, and signing out of Admin signs them out of the other Blasto apps too. Only operators get in: Core owners, and users whose Core account has the admin or operator role for Admin.

This part is for developers. Register Admin in Core as an OpenID Connect client with these addresses.

- Redirect: `https://ADMIN_HOST/api/auth/sso/callback`
- Back-channel logout: `https://ADMIN_HOST/api/auth/sso/backchannel-logout`
- After sign-out: `https://ADMIN_HOST/`

| Setting | Value |
| --- | --- |
| `CORE_SSO_URL` | HTTPS address of Core, equal to its token issuer. Setting it turns Core sign-in on. |
| `CORE_SSO_CLIENT_ID` | Client ID in Core. Default `admin`. |
| `CORE_SSO_CLIENT_SECRET` | Client secret. Store it with `wrangler secret put CORE_SSO_CLIENT_SECRET`. |
| `CORE` | Optional Worker service binding to Core for calls between the servers. Not available on Node. |

These settings are separate from `CORE_URL` and `CORE_API_TOKEN`, which connect Trust & Guardrails.

**While it is on.** Local owner sessions, owner setup and Admin 2FA are off. Manage passwords, 2FA and access in Core. If this browser already has a valid Admin session, opening Admin loads the app and does not show the Core sign-in card. If there is no Admin session, Admin asks Core once with a silent check. When Core already has a session, Admin signs the operator in and loads the app. When Core reports that nobody is signed in, Admin shows the sign-in card and waits 90 seconds before it checks silently again. The wait starts only after Core answers and ends early when the operator signs in. Admin confirms each session with Core at most every 15 seconds, so removing the operator permission takes effect within that time. Sign-out in Core reaches Admin immediately. If Core cannot be reached, operator requests return 503 `SSO_UNAVAILABLE` and sessions resume when Core is back. License checks, redemption and signup keep working.

**Theme.** Each operator picks System, Light or Dark in Settings or the account menu. Admin reads `theme_preference` from Core introspection and saves it with `PUT /api/profile/theme` on Core, using the Core session as the bearer. With a Core that does not offer this, or without Core sign-in, the choice stays in the browser and is shared through a cookie with the other apps under `blasto.dev`.

**Going back.** Remove `CORE_SSO_URL` and deploy to use the local owner account again. An existing owner keeps its password and 2FA. If there was never an owner, the first visitor creates one, so restrict access first.

## Optional Blasto Core connection

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. Enforce is the default for Blasto Core. Shadow mode is available only as an explicit diagnostic setting. Check the gateway logs for the decision ID, category and action. For a `review` decision, check whether the policy allowed and logged the request or held it for human review.

Set `CORE_URL` to the trusted Core HTTPS origin without a path in Wrangler variables. Store a Core bearer with `fleet:manage` using `wrangler secret put CORE_API_TOKEN`. For local development use the corresponding entries in the ignored `.dev.vars` with a test installation. Keep the bearer out of tenant instance URLs and the browser. Core enforces MFA and role checks. Lease issuance requires the owner role. Only the installation owner can set or clear a global stop.

You can migrate each setting independently. If `CORE_URL` is unset or empty, Admin uses `BLASTO_CORE_URL`. If `CORE_API_TOKEN` is unset or empty, Admin uses `BLASTO_CORE_TOKEN`.

By default the dashboard uses the bearer's own user and tenant. Only for a service or installation bearer, set `BLASTO_CORE_USER_IDS` to a comma-separated list of authorized Core user IDs to enable the user selector. Leave it unset for personal tokens. Core validates the selected user and isolates each tenant. Approval filters and audit searches operate within that user's visibility.

Open **Trust & Guardrails** as the Admin owner. The client checks public Core `GET /api/capabilities` for API version `2026-12-22` and `capabilities.trust_guardrails` v1 at `/api/trust`. The owner-only Admin routes under `/api/admin/trust` are listed in the [service contract](../spec/service.blastospec). Missing flags disable the corresponding controls. No Core setup is required for licensing, billing or recovery.

- Review the redacted preview before deciding a pending approval. A dry run simulates the decision without queuing, charging or dispatching the action.
- Each policy replaces the selected scope's limits. Blank means unlimited and zero freezes immediately. Supply a bot ID to include bot usage. Core tracks UTC windows, alerts at 75% and 90%, and freezes at 100%. For AI limits, configure provider-enforced `BLASTO_AI_MAX_TOKENS` and `BLASTO_AI_MAX_SPEND_USD` bounds on Core.
- Audit filters and row limits also apply to downloads. Undo submits the original event ID and Core records the inverse event.
- Grant exact connector scopes for one task. Copy the one-time lease token into secure storage before closing the dialog. Core v1 has no lease list. The dashboard retains lease metadata in memory for the current page and selected user. Verify existing tokens with their original context and a subset of scopes, or revoke by ID.
- Pause takes effect in Core immediately. Workers observe stopped claims on heartbeat. Review each visible stop. Resuming requires a reason and leaves cancelled work and revoked grants inactive.
- Blasto Pulse and Blasto Vibe report signals directly to Core. Admin polls the selected view and stop status every 15 seconds while monitoring. Reset each tripped rule for the bot with a reason, then explicitly resume its bot stop.

## Integration checks

Post JSON with Content-Type application/json. For example, replace the placeholder code with a test invite from Redeem Codes.

```sh
curl http://localhost:8787/api/capabilities
curl -H 'Content-Type: application/json' http://localhost:8787/api/licenses/redeem \
  -d '{"code":"REPLACE_ME","email":"operator@blasto.dev","send_email":false}'
curl -H 'Content-Type: application/json' http://localhost:8787/api/licenses/verify \
  -d '{"license_key":"REPLACE_ME"}'
```

Check `valid` before granting access. The `ok` flag indicates successful processing. A tenant ID lookup is informational and does not demonstrate possession of a key. Trial extension replaces the stored key and starts from the later of now and the old expiry. Copy the updated key after extending. Suspending a tenant affects all its licenses. Deleting it also deletes its licenses.

For offline verification import `verifyOffline(key, secret)` from src/licensing.ts on a trusted server. It returns null on malformed input or signature failure. A signed expired payload has valid=false. The MAC covers the unpadded base64url JSON segment, excluding the prefix. Anyone with the secret can also sign licenses. Never distribute it to untrusted clients. Offline checks cannot detect replacements, suspensions, revocations or deletions. Refresh online to enforce those changes.
