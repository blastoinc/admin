# Blasto Admin specs

`service.blastospec` is the live API v1 contract used by tests. `i18n.blastospec` is the localization contract.

Each other `.blastospec` file covers one module:

| File | Module |
| --- | --- |
| `auth.blastospec` | Local owner session and TOTP |
| `core-sso.blastospec` | Optional Core sign-in |
| `turnstile.blastospec` | Optional Cloudflare Turnstile |
| `licensing.blastospec` | Tenants, licenses, redeem codes, verify and check-in |
| `billing.blastospec` | Catalog, policy, bundles, deals and quotes |
| `signup.blastospec` | Invite-only signup and waitlist |
| `installer.blastospec` | Stack installer sign-in and grants |
| `trust.blastospec` | Owner Trust and Guardrails client |
| `recovery.blastospec` | Migrations, snapshots and crash rollback |
| `storage.blastospec` | Durable Objects, D1, Hyperdrive and native stores |
| `runtime.blastospec` | Shared Worker and Node dispatch, mail and releases |
| `dashboard.blastospec` | Owner dashboard and `/device` page |

Version 2 files record numeric business rules: annual prices, bundle prices, proration, trial days and custom invite length.

`blastospec.enforcement.json` in the repository root keeps coverage checks on warn.
