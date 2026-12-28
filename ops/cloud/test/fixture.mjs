import { randomUUID, randomBytes } from "node:crypto";
import { segment } from "../directory.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Journal } from "../state.mjs";

export const hex = (length = 16) => randomBytes(length).toString("hex");

export function config() {
  // Configuration values are checked as data only. The test transport rejects
  // everything outside its local fixture and never makes a network request.
  const cluster = name => ({ host: name + ".cluster-fixture.invalid.rds.amazonaws.com", port: 3306, ca: "/fixture",
    tunnelId: randomUUID(), serviceId: randomUUID(), pool: 5 });
  return { account: hex(), zone: hex(), maxConfigs: 10, publicKey: "fixture-key", emailFrom: "test@blasto.dev",
    clusters: { a: cluster("a"), b: cluster("b") } };
}

export function sample(products = Object.keys(segment)) {
  const id = randomUUID(), token = id.replaceAll("-", ""), name = "bc" + token.slice(0,28), slug = "alpha";
  return { id, database: name, db_user: name, host: slug + ".core.blasto.dev", slug, bucket: "blasto-cloud-" + token,
    stage: "queued", cluster: "a", destination: "", revision: 2, email: "owner@example.com", name: "Test",
    origins: Object.fromEntries(products.map(app => [app, "https://" + slug + "." + segment[app] + ".blasto.dev"])),
    price: { products, seats: 2 }, license_key: randomUUID() };
}

export function journal(t, job) {
  const dir = mkdtempSync(join(tmpdir(), "cloud-fixture-")), key = hex(32);
  const store = new Journal(dir, job.id, key, true);
  t.after(() => { rmSync(dir, { recursive: true, force: true }); });
  return { dir, key, store };
}

export function http(c) {
  const api = "https://api.cloudflare.com/client/v4/", account = "accounts/" + c.account, zone = "zones/" + c.zone;
  const drives = [], buckets = {}, routes = [], scripts = {};
  const context = {
    drives, buckets, routes, scripts, publicAccess: false, custom: [], tls: "verify_full", dns: true,
    hosts: Object.values(segment).map(app => "*." + app + ".blasto.dev"), posts: [],
    create({ worker }) {
      scripts[worker.name] = { bindings: [{ type: "plain_text", name: "BLASTO_CLOUD_INSTALLATION",
        text: worker.vars.BLASTO_CLOUD_INSTALLATION }] };
    },
  };
  const fetcher = async (url, init) => {
    if (!url.startsWith(api) || init.redirect !== "error") throw Error("fixture refuses network");
    const path = url.slice(api.length), { method } = init;
    const body = init.body && JSON.parse(init.body);
    if (body) context.posts.push([method, path]);
    const result = value => value ? Response.json({ result: value, success: true }) : new Response(null, { status: 404 });
    if (path === zone) return result({ name: "blasto.dev", status: "active", account: { id: c.account } });
    if (path === zone + "/settings/always_use_https") return result({ value: "on" });
    if (path === zone + "/ssl/certificate_packs?status=all") return result([{ status: "active", hosts: context.hosts }]);
    if (path.startsWith(zone + "/dns_records?")) return result([{ type: "AAAA", proxied: context.dns }]);
    if (path.startsWith(zone + "/workers/routes")) {
      if (method === "GET") return result(routes);
      if (method === "POST") { routes.push({ ...body, id: hex() }); return result(routes.at(-1)); }
      const old = routes.find(r => path.endsWith("/" + r.id));
      if (old && method === "PUT") return result(Object.assign(old, body));
    }
    if (path.startsWith(account + "/workers/scripts/")) return result(scripts[path.split("/").at(-2)]);
    if (path.startsWith(account + "/connectivity/directory/services/")) {
      const db = Object.values(c.clusters).find(d => path.endsWith("/" + d.serviceId));
      if (!db) throw Error("unknown cluster");
      return result({ type: "tcp", app_protocol: "mysql", tcp_port: db.port, tls_settings: { cert_verification_mode: context.tls },
        host: { hostname: db.host, resolver_network: { tunnel_id: db.tunnelId } } });
    }
    if (path === account + "/hyperdrive/configs") {
      if (method === "GET") return result(drives);
      const cfg = { ...body, id: hex() };
      if (!body.origin.password) throw Error("missing password");
      delete cfg.origin.password;
      drives.push(cfg); return result(cfg);
    }
    if (path.startsWith(account + "/hyperdrive/configs/")) return result(drives.find(d => path.endsWith("/" + d.id)));
    if (path === account + "/r2/buckets" && method === "POST")
      return result(buckets[body.name] = { ...body, creation_date: new Date().toISOString() });
    if (path.endsWith("/domains/managed")) return result({ enabled: context.publicAccess });
    if (path.endsWith("/domains/custom")) return result({ domains: context.custom });
    if (path.startsWith(account + "/r2/buckets/")) return result(buckets[path.split("/").at(-1)]);
    throw Error("unexpected simulated request");
  };
  return Object.assign(context, { fetcher });
}
