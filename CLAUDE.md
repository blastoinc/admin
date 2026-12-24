# Blasto Admin

Follow [AGENTS.md](AGENTS.md). Read [setup](docs/SETUP.md) before changing owner authentication or email handling. The Worker entry is src/index.ts. Rules live in `blasto/` and src/app.ts carries them out. Keep public verification responses compatible with API v1. Use test fixtures for credentials, recipients and keys.

Follow `spec/i18n.blastospec` on every PR. Localize all UI and email copy in both `src/locales/en.json` and `es.json` with identical keys and placeholders. Use `src/datetime.ts` and the selected Intl locale for every displayed date and time. Never hardcode English dates or show raw ISO timestamps. Preserve API fields and pass the i18n checks in `npm test`.

Keep the Node 22 server and Worker on the shared dispatch and API handlers. Isolate native imports from the Worker bundle. Keep PostgreSQL optional for source deployments. Preserve HMAC v1 verification and signed Ed25519 check-in behavior, including payment restoration without data loss. Maintain BlastoSpec v5, both test entrypoints and [self-hosting instructions](docs/self-hosting.md). Keep maps, credentials and TypeScript sources out of release images. Use an en dash for missing display values.

Consult the Trust & Guardrails consumer in [BlastoSpec v5](spec/service.blastospec) and [setup](docs/SETUP.md) for the optional Core integration. Keep enforcement and immutable audit data in Core. Use the owner-only client, honor each v1 capability and keep previews free of dispatches and automatic retries.

Core sign-in rules live in blasto/sso.blasto. src/core-sso.ts calls Core and runs only when `CORE_SSO_URL` is set. Keep local owner authentication unchanged without it. Admit only Core operators, refuse access when Core is unreachable and keep `architecture.auth.core_sso` in [BlastoSpec v5](spec/service.json) and [setup](docs/SETUP.md#optional-sign-in-with-blasto-core) aligned.

Signup and waitlist rules live in blasto/signup.blasto. src/signup.ts stores the records. Read docs/SIGNUP.md before changing the integration. Keep owner notes and redemption history private. Schedule waitlist alerts outside the transaction and concurrency gate. Use formal Spanish and avoid long dashes in all copy.

Require BLASTO_INVITE_SERVICE_SECRET for server-only invite redemption on both aliases. Allowlist CORS only for waitlist and validation. Persist fixed-window limits in AdminDO and deduplicate alerts by normalized email until deletion. Keep the 6 to 64 character custom code rule, tests, docs/SIGNUP.md and spec/service.blastospec aligned.

Keep the database choice consistent across Blasto services: `BLASTO_DATABASE` is `hyperdrive` (MySQL, recommended) or `d1`, with bindings `HYPERDRIVE` and `DB`. Unset must keep Durable Object storage. Self-hosted MySQL uses `STORAGE_BACKEND=mysql`. Write state only through the storage passed to the handlers so src/adapters/mirror.ts can commit it, and register new SQL tables there. Import mysql2 only through src/hyperdrive.ts and the Node server.

Write install docs for people without technical knowledge. They know at most their domain and never paste keys. blastoinc/stack-installer automates the technical setup, so keep manual steps in the developer sections and keep `npm run setup` usable without prompts. Blasto Node installs compute and the AI worker only.

Follow the `compiled-only-distribution` invariant in [spec/service.blastospec](spec/service.blastospec) for every customer release.

## Core safety

Open-source [core-safety](https://github.com/blastoinc/core-safety) is always on in front of every Blasto Core deployment. It runs in enforce mode, blocks serious public safety harms and fails closed on content requests. Enforce is the default for Blasto Core. Shadow mode is available only as an explicit diagnostic setting. Check the gateway logs for the decision ID, category and action. For a `review` decision, check whether the policy allowed and logged the request or held it for human review.

## Language Requirement (Blasto Only)
All Cloudflare Worker and Node service logic in this repository must stay written in the **Blasto programming language** (`.blasto` source files compiled to `program.wasm`). Do not rewrite or regress business logic back into TypeScript or JavaScript. This is a merge requirement for people and agents.

* Put every new or changed rule in `blasto/`: validation, limits, sign-in and permission decisions, routing, licensing, signup, installer, recovery, trust, pricing, pagination, language and formatting choices. `architecture.blasto_wasi` in [the service contract](spec/service.blastospec) lists the module for each domain.
* Keep TypeScript and JavaScript to the bridge: HTTP, storage and transactions, crypto, email and object storage, `Intl` formatting, HTML and CSS templates, browser scripts, the WASM loader, and build and test tooling. The bridge gathers facts, calls Blasto through `src/rules.ts` and carries out the answer. It must not repeat a rule, a limit or a default from `blasto/`.
* Add an assertion to `blasto/main.blasto` for each rule. Run `npm run test:blasto`, `npm run build:blasto` and `npm test`, then commit `generated/blasto` with the sources. `node scripts/build-blasto.mjs --check` must pass.
* `test/blasto-worker.test.js` fails when TypeScript calls a missing rule or stops calling an existing one. Never delete a Blasto rule to move it into TypeScript.
