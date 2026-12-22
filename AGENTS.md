# Blasto Admin development

Keep strict TypeScript and zero runtime dependencies. Run `npm ci`, `npx tsc --noEmit` and `npm test`. Keep the Node ESM loader and directory test entry compatible with Node 20 and 22.

Keep all operator routes behind the owner session. Group redemption writes in a synchronous transaction after signing and inside the Durable Object concurrency gate. Keep email delivery outside transactions. Never log passwords, signing secrets, authenticator secrets, codes or keys. Update the contract and tests with route changes. Exercise dashboard changes with local Wrangler.
