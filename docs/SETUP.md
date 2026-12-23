# Blasto Admin setup

## Signup integration

Run `wrangler secret put BLASTO_INVITE_SERVICE_SECRET` and provision the same secret in trusted calling services. For local use keep it in .dev.vars. Redemption returns 503 until configured. Keep credentials out of browser bundles and logs. Set ALLOWED_ORIGINS to comma-separated additional exact origins for waitlist and validation only. See [signup requirements](SIGNUP.md).

## Local development

Use Node 20.19+ or 22. Install Wrangler 4 separately and make its executable available on PATH. The project has two development dependencies and no runtime packages.

```sh
npm ci
cp .dev.vars.example .dev.vars
npm run typecheck
npm test
npm run dev
```

Open the local URL printed by Wrangler. The first visitor creates the single owner with a username and a 12-256 character password. Local data persists in Wrangler's state directory. Production uses a separate SQLite-backed Durable Object.

In Settings, choose Set up 2FA, enter the displayed secret in an authenticator and submit its current six-digit code. Store a backup of the secret securely. Changing 2FA invalidates other sessions. Disabling it requires a current code. Sessions last 12 hours. There is no password reset or second operator.

## Production

1. Authenticate Wrangler with the intended Cloudflare account. Review the binding and v1 migration in wrangler.jsonc.
2. Restrict first access to the owner before publishing. For example, protect the setup route and panel with Cloudflare Access and disable or cover alternate Worker hostnames. The first successful setup request claims the deployment. Keep discovery, verification and redemption reachable by authorized integrations.
3. Set ADMIN_PUBLIC_URL to the HTTPS panel origin. If using offline verification, provision a strong random shared secret using `wrangler secret put LICENSE_SIGNING_SECRET`. With no configured value the object generates and stores its own key. There is no public key export. Changing signing secrets invalidates existing keys.
4. For live email, enable the commented EMAIL binding and set EMAIL_FROM to a verified sender. Leave EMAIL unbound during development. Send requests with `send_email: true` to opt in. Inspect the delivery field for sent, outbox or failed. Stored messages contain keys and codes. Failed delivery does not undo grants, and there is no automatic retry.
5. Run `npm run deploy`, complete owner setup immediately and test sign-out, sign-in and 2FA. Configure edge rate limits on public endpoints. Keep stored state, secrets and outbox data private.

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
