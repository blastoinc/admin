# Self-hosting Blasto Admin

This guide is for developers and server administrators. To install Admin without technical steps, see [Install](SETUP.md#install).

Both entrypoints serve the same dashboard, owner sessions, v1 APIs and recovery handlers. Restrict ingress to the owner until setup finishes. Use a dedicated HTTPS origin in production, set ADMIN_PUBLIC_URL to that exact origin and terminate TLS at a trusted proxy. Keep request bodies, cookies, environment values and mail out of logs. Protect backups like production credentials.

Browsers keep the styles, scripts and copy below `/assets/` for a year, because their addresses change with their content. An update needs no cache purge. Pages, API answers and installer downloads are sent with `Cache-Control: no-store`. A proxy in front of Admin must keep these headers and must not add its own caching.

## Node and VPS

Use a current patched Node 22 release (22.13+ for built-in SQLite without a flag). CI also exercises portable code on Node 20. From a private checkout, copy .env.example to .env, restrict file permissions, edit settings and run the following.

```sh
npm ci
node --env-file=.env --loader ./scripts/loader.mjs src/server.ts
```

For local HTTP setup, set `BLASTO_LOCAL_MODE=true` in .env before starting. Keep HOST=127.0.0.1 and ADMIN_PUBLIC_URL=http://localhost:8080. Both the public URL and incoming Host must use localhost, a subdomain of localhost, 127.0.0.1 or [::1]. The API then omits Secure from HttpOnly, SameSite=Lax session cookies and permits credentialed CORS from HTTP and HTTPS loopback origins on any port. Use the same hostname for the dashboard and API so SameSite cookies work. Enable this only when you trust other local services. Leave it disabled for production. Owner authentication and Ed25519 signing and verification remain required.

The source loader needs the development TypeScript package. With variables already exported, use `npm start`. Open http://localhost:8080 for local setup. On a VPS, use a dedicated unprivileged service account, a persistent working directory, a process supervisor and a loopback reverse proxy. SIGTERM and SIGINT stop new connections and drain queued operations. GET /healthz checks the HTTP process. GET /api/health reports migration and recovery state.

## Docker and Compose

Prepare .env as above. Compose maps the service to loopback and stores the database and objects in a named volume. Choose one deployment method.

* Build locally with `docker compose up -d --build`.
* For private Docker Hub deployment, authenticate with `docker login`, set ADMIN_IMAGE to your authorized image tag or digest, then use `docker compose pull` and `docker compose up -d --no-build`.

The image copies only the minified application bundle into a fresh Node runtime. It runs as the node user. The builder bundles the MySQL and PostgreSQL drivers too. Keep the registry private. Minification and disabled source maps cannot prevent inspection of executable code or browser assets.

## Storage and mail

* For SQLite, keep one process per database on persistent local disk. Stop writes before copying the database and object directory for backup. Restore them together with the original signing configuration. The sqlite factory accepts a compatible synchronous driver.
* For MySQL, set STORAGE_BACKEND=mysql and DATABASE_URL=mysql://USER:PASSWORD@HOST:3306/DATABASE. Hyperdrive and D1 are Cloudflare bindings, so Node and Docker connect to MySQL directly. Across a network, append `?ssl={"verifyIdentity":true}` to verify the server certificate and name. The driver is included in the image and in `npm ci`. Records and table names match the [Worker setup](SETUP.md#database), including table creation, packet size and the errors returned when the database is unavailable. Each request commits only the records it changed, and mail is sent after the commit. Several replicas can share one database. Every replica loads the records into memory on its first request. Changing the backend starts a separate store.
* For PostgreSQL, set STORAGE_BACKEND=postgres and DATABASE_URL for a direct TLS connection. Source deployments need the optional `pg@8.16.3` package available alongside the app. Grant table creation in a dedicated schema or precreate `blasto_admin(id integer primary key, image bytea not null)` with read and write access. The adapter loads a SQLite image into a private temporary directory, then commits the image before delivery and saves outbox changes afterward. A session advisory lock serializes requests through delivery. Use session pooling only. This transfers the entire database per request and suits small, low-traffic installations. Provide protected temporary space and regular PostgreSQL backups. Changing the backend starts a separate store.
* OBJECT_STORAGE_BACKEND selects local or s3. Local keys are hashed into filenames. Configure an existing bucket, path-style regional endpoint origin, matching region and AWS credentials for S3 or MinIO. Include AWS_SESSION_TOKEN for temporary credentials. The application exposes these adapters internally. Existing records and recovery snapshots remain in the database. No public object routes are added.
* For SMTP set EMAIL_FROM and SMTP_HOST. Default transport uses implicit TLS on port 465. Set both SMTP_USER and SMTP_PASS for AUTH PLAIN. Plaintext mode is for a trusted unauthenticated relay only. STARTTLS is unsupported. Without mail configuration or on delivery failure, inspect the owner outbox.

## Optional Cloudflare Turnstile

Leave `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` unset to keep browser forms working without a bot check. To enable Turnstile, set both keys in `.env`. The site key is public. Keep the secret out of logs and the image. Set `TURNSTILE_REQUIRED=true` only when you intend to require the check. If that flag is on, or if only one key is set, login, setup and installer device email actions fail closed until both keys are present.

## Sign-in with Blasto Core

Set CORE_SSO_URL and CORE_SSO_CLIENT_SECRET in .env to replace the owner account with Core accounts that have operator permission. ADMIN_PUBLIC_URL must match the redirect address registered in Core. See [Core sign-in](SETUP.md#optional-sign-in-with-blasto-core).

## AWS and Kubernetes

On EC2 use the VPS instructions with encrypted EBS. On ECS use a private image, an HTTPS load balancer, Secrets Manager injection and persistent storage, RDS MySQL or RDS PostgreSQL. For Kubernetes use a single replica, Recreate strategy, private registry pull secret, Secret environment variables, HTTPS ingress and a writable persistent volume at /data for UID 1000. Probe port 8080 at /healthz. Allow shutdown time for pending requests and mail. Rotate injected credentials before expiry.

## Cloudflare

Follow [Worker setup](SETUP.md). Run `npm run setup` to select Hyperdrive with MySQL (recommended) or D1. Without a choice, storage stays in ADMIN. Wrangler selects send_email through EMAIL. Bind an optional R2 bucket as BUCKET. STORAGE_BACKEND applies only to the Node entrypoint and BLASTO_DATABASE only to the Worker. Keep upload_source_maps disabled and use Wrangler secrets for signing material.

## Signed check-in and payment enforcement

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. Enforce is the default for Blasto Core. Shadow mode is available only as an explicit diagnostic setting. Check the gateway logs for the decision ID, category and action. For a `review` decision, check whether the policy allowed and logged the request or held it for human review. Screening is temporarily paused: it runs in `shadow` mode, which logs what it would block and lets it pass, except child sexual abuse material, which is always blocked.

Blasto Free grant, computer and status routes need BLASTO_FREE_SERVICE_SECRET and MACHINE_PEPPER. Call them only from a trusted backend.

Preserve LICENSE_SIGNING_SECRET or the stored HMAC secret. Existing keys and /api/licenses/verify keep their v1 meaning. Generate a separate Ed25519 pair in a protected environment. These commands write base64 DER to private files.

```sh
umask 077
openssl genpkey -algorithm ED25519 -out signing.pem
openssl pkcs8 -topk8 -nocrypt -in signing.pem -outform DER | openssl base64 -A > private.b64
openssl pkey -in signing.pem -pubout -outform DER | openssl base64 -A > public.b64
```

Set LICENSE_ED25519_PRIVATE_KEY from private.b64 and LICENSE_ED25519_PUBLIC_KEY from public.b64. Pin only the public key in clients. Keep key files outside version control. Set LICENSE_RENEW_URL to the payment page.

1. POST JSON containing license_key to /api/v1/licenses/checkin. Missing signing configuration returns 503. Invalid or replaced keys must be rejected.
2. Verify the signed field with verifyManifest and the pinned public key. It contains unpadded base64url JSON and an Ed25519 signature over that encoded segment, separated by a dot. Require the expected tenant and license IDs. Reject invalid signatures and older responses. Use only verified fields for decisions and links.
3. For a Blasto Free license, include machine_hash on check-in so Admin can bind that computer. The signed entitlements include free_premium_caps. Call accessState before protected actions. Refresh daily at nextCheckInAt. Only during connectivity loss, permit cached active access for up to LICENSE_OFFLINE_GRACE_HOURS after that deadline (default 72), capped at license expiry. Grace is computed locally. On HTTP 402 LICENSE_SUSPENDED immediately replace cached permission with denial. Keep customer data and renewal access available. Retry after payment. Offline clients learn of revocation on reconnect or lose access at the deadline.
4. After confirming non-payment, the owner can POST a status of suspended_unpaid to /api/admin/licenses/:id/status or PATCH /api/admin/tenants/:id for tenant-wide suspension. Expired and revoked licenses retain their reason and yield suspended_unpaid access. After confirmed payment restore the affected status to active. For expired licenses include a future expires_at and distribute the returned replacement key. Restore a separately suspended tenant as well. Check in immediately to resume service.

Payment confirmation is operator-driven. This service does not collect funds or control disconnected products directly. Legacy HMAC verification alone cannot enforce online suspension.
