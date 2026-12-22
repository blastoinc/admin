import { createServer } from "node:http";
import process from "node:process";
const { env } = process;
import { dispatch } from "./index.ts";
import { handle } from "./app.ts";
import { Recovery } from "./migrations.ts";
import { localDatabase, postgres } from "./adapters/storage.ts";
import { localObjects, s3 } from "./adapters/object-storage.ts";
import { smtp } from "./adapters/email.ts";

const backend = env.STORAGE_BACKEND || (env.DATABASE_URL ? "postgres" : "sqlite");
const objects = env.OBJECT_STORAGE_BACKEND || "local";
if (!["local","s3"].includes(objects) || !["sqlite","postgres"].includes(backend) ||
    (backend === "postgres" && !env.DATABASE_URL)) throw Error("Invalid native storage configuration");
const database = backend === "postgres" ? await postgres(env.DATABASE_URL!) :
  localDatabase(env.SQLITE_PATH || "admin.db");
const origin = new URL(env.ADMIN_PUBLIC_URL || "http://localhost:8080").origin;
const config = {
  ...env, ADMIN_PUBLIC_URL: origin,
  EMAIL: env.SMTP_HOST ? smtp(env) : undefined,
  OBJECTS: objects === "s3" ? s3(env) : localObjects(env.OBJECT_DIR || "objects"),
};
const recoveries = new WeakMap<import("./adapters/storage.ts").AdminStorage, Recovery>();
let pending = Promise.resolve();
function api(request: Request) {
  const result = pending.then(() => database.run(async (storage, flush) => {
    const recovery = recoveries.get(storage) ?? new Recovery(storage);
    recoveries.set(storage, recovery);
    return handle(request, storage.kv, config, async fn => {
      const value = await fn();
      await flush();
      return value;
    }, fn => storage.transactionSync(fn), recovery);
  }));
  pending = result.then(() => {}, () => {});
  return result;
}
const server = createServer(async (req,res) => {
  try {
    const url = new URL(origin + (req.url || "/"));
    if (url.origin !== origin) throw Error("Invalid origin");
    if (url.pathname === "/healthz") {
      res.writeHead(200);
      return res.end();
    }
    const headers = new Headers();
    for (const [name,value] of Object.entries(req.headers))
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
    if (!headers.has("host")) throw Error("Missing host");
    const body = new Uint8Array(65536);
    let size = 0;
    for await (const chunk of req) {
      if (size + chunk.length > body.length) {
        res.writeHead(413);
        return res.end();
      }
      body.set(chunk,size);
      size += chunk.length;
    }
    const request = new Request(url.href, {method:req.method, headers, body:size ? body.slice(0,size) : undefined});
    const response = await dispatch(request, () => api(request));
    const data = new Uint8Array(await response.arrayBuffer());
    const output: Record<string,string> = {};
    response.headers.forEach((value,key) => { output[key] = value; });
    res.writeHead(response.status, output);
    res.end(data);
  } catch {
    res.writeHead(500);
    res.end();
  }
});
server.listen(Number(env.PORT || 8080), env.HOST || "127.0.0.1");
for (const signal of ["SIGTERM","SIGINT"])
  process.once(signal, () => server.close(() => { void pending.then(() => database.close()); }));
