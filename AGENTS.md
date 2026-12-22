# Blasto Admin development

Keep strict TypeScript and zero runtime dependencies. Run `npm ci`, `npx tsc --noEmit` and `npm test`. Keep the Node ESM loader and directory test entry compatible with Node 20 and 22.

Keep all operator routes behind the owner session. Group redemption writes in a synchronous transaction after signing and inside the Durable Object concurrency gate. Keep email delivery outside transactions. Never log passwords, signing secrets, authenticator secrets, codes or keys. Update the contract and tests with route changes. Exercise dashboard changes with local Wrangler.

Follow `spec/i18n.json` on every PR. Localize all UI and email copy in both `src/locales/en.json` and `es.json` with identical keys and placeholders. Use `src/datetime.ts` and the selected Intl locale for every displayed date and time. Never hardcode English dates or show raw ISO timestamps. Preserve API fields and pass the i18n checks in `npm test`.

For Trust & Guardrails, update the BlastoSpec v5 consumption and owner routes in `spec/service.json` first. Gate each operation on Core discovery and keep the Core origin, bearer and allowed principal selection under server control. Keep Core network calls outside the Durable Object concurrency gate. Never persist or log lease tokens. Test older Core, partial capabilities and localized errors with fixtures.
