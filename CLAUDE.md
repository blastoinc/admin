# Blasto Admin

Follow [AGENTS.md](AGENTS.md). Read [setup](docs/SETUP.md) before changing owner authentication or email handling. The Worker entry is src/index.ts and routing lives in src/app.ts. Keep public verification responses compatible with API v1. Use test fixtures for credentials, recipients and keys.

Follow `spec/i18n.json` on every PR. Localize all UI and email copy in both `src/locales/en.json` and `es.json` with identical keys and placeholders. Use `src/datetime.ts` and the selected Intl locale for every displayed date and time. Never hardcode English dates or show raw ISO timestamps. Preserve API fields and pass the i18n checks in `npm test`.

Keep the Node 22 server and Worker on the shared dispatch and API handlers. Isolate native imports from the Worker bundle. Keep PostgreSQL optional for source deployments. Preserve HMAC v1 verification and signed Ed25519 check-in behavior, including payment restoration without data loss. Maintain BlastoSpec v5, both test entrypoints and [self-hosting instructions](docs/self-hosting.md). Keep maps, credentials and TypeScript sources out of release images. Use an en dash for missing display values.
