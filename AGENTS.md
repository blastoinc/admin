# Blasto Admin development

Keep strict TypeScript and zero runtime dependencies. Run `npm ci`, `npx tsc --noEmit` and `npm test`. Keep the Node ESM loader and directory test entry compatible with Node 20 and 22.

Keep all operator routes behind the owner session. Group redemption writes in a synchronous transaction after signing and inside the Durable Object concurrency gate. Keep email delivery outside transactions. Never log passwords, signing secrets, authenticator secrets, codes or keys. Update the contract and tests with route changes. Exercise dashboard changes with local Wrangler.

Follow `spec/i18n.blastospec` on every PR. Localize all UI and email copy in both `src/locales/en.json` and `es.json` with identical keys and placeholders. Use `src/datetime.ts` and the selected Intl locale for every displayed date and time. Never hardcode English dates or show raw ISO timestamps. Preserve API fields and pass the i18n checks in `npm test`.

Keep the Node 22 server and Worker on the shared dispatch and API handlers. Isolate native imports from the Worker bundle. Keep PostgreSQL optional for source deployments. Preserve HMAC v1 verification and signed Ed25519 check-in behavior, including payment restoration without data loss. Maintain BlastoSpec v5, both test entrypoints and [self-hosting instructions](docs/self-hosting.md). Keep maps, credentials and TypeScript sources out of release images. Use an en dash for missing display values.

For Trust & Guardrails, update the BlastoSpec v5 consumption and owner routes in `spec/service.blastospec` first. Gate each operation on Core discovery and keep the Core origin, bearer and allowed principal selection under server control. Keep Core network calls outside the Durable Object concurrency gate. Never persist or log lease tokens. Test older Core, partial capabilities and localized errors with fixtures.

Core sign-in (src/core-sso.ts) replaces the owner session only when `CORE_SSO_URL` is set. Require operator permission from Core introspection at sign-in and on recheck. Keep calls to Core outside the gate and never throw inside work passed to `run`. Never accept local owner sessions while Core sign-in is on, and never log tokens, passwords or the client secret.

Keep signup invites and their lookup indexes separate from license codes. Commit redemption, approval, pending email indexes and related audit changes under the AdminDO gate in synchronous transactions. Preserve signup state across license snapshot rollback. Keep docs/SIGNUP.md aligned with spec/service.blastospec.

Require BLASTO_INVITE_SERVICE_SECRET for server-only invite redemption on both aliases. Allowlist CORS only for waitlist and validation. Persist fixed-window limits in AdminDO and deduplicate alerts by normalized email until deletion. Keep the 6 to 64 character custom code rule, tests, docs/SIGNUP.md and spec/service.blastospec aligned.

Keep the database choice consistent across Blasto services: `BLASTO_DATABASE` is `hyperdrive` (MySQL, recommended) or `d1`, with bindings `HYPERDRIVE` and `DB`. Unset must keep Durable Object storage. Self-hosted MySQL uses `STORAGE_BACKEND=mysql`. Write state only through the storage passed to the handlers so src/adapters/mirror.ts can commit it, and register new SQL tables there. Import mysql2 only through src/hyperdrive.ts and the Node server.

Installer sign-in (src/installer.ts, src/device-page.ts) is public and must not reveal whether an address has an account. Store only hashes of device codes, email codes and access tokens. Pass a `record` to `deliver` so that failed mail never puts a code in the outbox. Read release files outside the gate. Keep docs/INSTALLER.md, spec/service.blastospec and docs/ACCOUNT_API.md in blastoinc/stack-installer aligned.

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
