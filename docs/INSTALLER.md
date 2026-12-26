# Installer sign-in

Customers of Blasto Inc sign in from the [Blasto stack installer](https://github.com/blastoinc/stack-installer) and receive their license and the release. This runs on Blasto Inc's own Admin at `admin.blasto.dev`. Customer installations leave it off.

## What the customer does

1. The installer opens a page in the browser and shows a code. The page shows the same code.
2. The customer enters the email of their Blasto account and receives a code with 8 digits.
3. The customer enters that code and chooses **Connect**. The installer continues by itself.

There is no password, and nothing is typed into the installer. The page looks the same for every address, so it never tells who has an account.

## Turn it on

These steps are for Blasto Inc staff. Every setting is required. If one is missing, the installer says that sign-in is not available and changes nothing.

| Setting | Purpose |
| --- | --- |
| `EMAIL` binding and `EMAIL_FROM` | Sends the codes. Self-hosted Admin uses `SMTP_HOST` instead of the binding. |
| `LICENSE_ED25519_PRIVATE_KEY` and `LICENSE_ED25519_PUBLIC_KEY` | Sign the license check-ins of the installed apps. Base64 DER, PKCS8 and SPKI. Store the private key as a secret. |
| `BUCKET` | R2 bucket that holds the release. Self-hosted Admin uses its object storage. |
| `ADMIN_PUBLIC_URL` | HTTPS address used in links and as the license server. |

Keep the edge rate limits on `/api/v1/installer/`. The limits in Admin count per address and per email.

Optional Cloudflare Turnstile can protect the `/device` email and code forms. Leave `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` unset to keep those forms working without a token. See [Setup](SETUP.md#optional-cloudflare-turnstile).

## Publish a release

1. Run **Build stack packages** in the stack installer repository and download the result.
2. For on-premise installs, add the container images to `release.json`:

```json
{
  "version": "1.0.0",
  "packages": { "core": { "file": "blasto-core-1.0.0.tgz", "sha256": "64 hex characters" } },
  "images": { "core": "registry.example/core@sha256:64 hex characters" }
}
```

3. Sign the description with `npm run sign-release` in the stack installer repository. This adds `signed` to `release.json`. Installed copies update only to a signed release.
4. Upload the packages first and `release.json` last. The new release is live as soon as `release.json` is replaced.

```sh
npx wrangler r2 object put BUCKET_NAME/installer/blasto-core-1.0.0.tgz --remote --file blasto-core-1.0.0.tgz
npx wrangler r2 object put BUCKET_NAME/installer/release.json --remote --file release.json
```

`packages` and `images` each need all seven parts: `admin`, `core`, `core-safety`, `bots`, `pulse`, `vibe` and `command-center`. The installer always puts `core-safety` in front of Core, so it is part of every release without being a licensed product. An incomplete target returns 503 `INSTALLER_RELEASE_UNAVAILABLE`. Keep the bucket private. Admin hands out links that work for one hour.

Admin does not hand out a registry login. The images must be readable without one until Blasto has a registry that issues short-lived credentials.

## Who gets what

| Account | Answer |
| --- | --- |
| Valid license that covers every app | License and release |
| Valid license without every app | `plan_incomplete` |
| Early access request under review | `access_pending` |
| No valid license, or a blocked tenant | `no_license` |

The email must match the tenant in Admin. The newest license that covers every app is used. The address is checked again on each request, so suspending a tenant takes effect at once.

## Updates of installed copies

An installed copy asks `POST /api/v1/installer/updates` for the current release. It sends its own license key and its target, so nobody has to sign in. The answer holds only the release, with the same one hour links. The license must be valid and cover every app, as in the table above. A suspended tenant gets no updates and keeps what is installed.

Admin passes `signed` on without checking it. The installer checks the signature with the public key it was built with, so a changed release or a compromised Admin cannot install other code.

## Safety

- Device codes last 15 minutes, email codes 10 minutes and five attempts, and access 2 hours. Device codes and email codes work once.
- Admin stores only hashes of them. They never appear in the outbox, the audit history or logs. A failed email leaves a record without the code.
- A license key in an update request is never logged or stored. Requests are limited per address.
- An approved sign-in appears in the audit history as "Installer connected".

The routes, limits and errors are listed in the [service contract](../spec/service.blastospec).
