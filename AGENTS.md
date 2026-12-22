# Blasto Admin development

Keep strict TypeScript and zero runtime dependencies. Run `npm ci`, `npx tsc --noEmit` and `npm test`. Keep the Node ESM loader and directory test entry compatible with Node 20 and 22.

Keep all operator routes behind the owner session. Group redemption writes in a synchronous transaction after signing and inside the Durable Object concurrency gate. Keep email delivery outside transactions. Never log passwords, signing secrets, authenticator secrets, codes or keys. Update the contract and tests with route changes. Exercise dashboard changes with local Wrangler.

Follow `spec/i18n.json` on every PR. Localize all UI and email copy in both `src/locales/en.json` and `es.json` with identical keys and placeholders. Use `src/datetime.ts` and the selected Intl locale for every displayed date and time. Never hardcode English dates or show raw ISO timestamps. Preserve API fields and pass the i18n checks in `npm test`.

Keep signup invites and their lookup indexes separate from license codes. Commit redemption, approval, pending email indexes and related audit changes under the AdminDO gate in synchronous transactions. Preserve signup state across license snapshot rollback. Restrict wildcard CORS to public signup routes. Keep docs/SIGNUP.md aligned with spec/service.json.
