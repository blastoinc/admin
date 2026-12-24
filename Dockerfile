FROM node:22-bookworm-slim AS bundle
WORKDIR /build
RUN npm install --no-save --no-audit --no-fund esbuild@0.25.12 pg@8.16.3 mysql2@3.27.0
COPY src ./src
COPY scripts/blasto-node.mjs ./src/blasto-program.ts
RUN ./node_modules/.bin/esbuild src/server.ts --bundle --platform=node --target=node22 \
    --format=esm --minify --external:pg-native --outfile=/out/server.mjs \
    --banner:js="import {createRequire} from 'node:module';const require=createRequire(import.meta.url);"

FROM node:22-bookworm-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=bundle /out/server.mjs ./server.mjs
COPY generated/blasto/program.wasm /generated/blasto/program.wasm
ENV HOST=0.0.0.0 PORT=8080 SQLITE_PATH=/data/admin.db OBJECT_DIR=/data/objects
USER node
EXPOSE 8080
CMD ["node","server.mjs"]
