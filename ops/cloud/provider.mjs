// Production operator adapter. Test callers supply an in-memory HTTP transport.
// No account secrets enter the workspace Workers or the Admin directory.
import { cfid, clusterId, workerName, publicName } from "./directory.mjs";

const route = host => host + "/*";
const idPattern = /^[0-9a-f]{8}(?:-?[0-9a-f]{4}){3}-?[0-9a-f]{12}$/;
const endpoint = "https://api.cloudflare.com/client/v4";

export function settings(config) {
  if (!cfid(config?.account) || !cfid(config.zone) || !Number.isSafeInteger(config.maxConfigs) || config.maxConfigs < 1 ||
      !Object.keys(config.clusters || {}).length || !/^[a-z0-9._+-]+@blasto\.dev$/i.test(config.emailFrom))
    throw Error("invalid Cloudflare account settings");
  const seen = new Set();
  for (const [name, cluster] of Object.entries(config.clusters)) {
    if (!clusterId(name) || !idPattern.test(cluster.serviceId) || !idPattern.test(cluster.tunnelId) ||
        !/^[a-z0-9-]+\.cluster-[a-z0-9-]+\.[a-z0-9-]+\.rds\.amazonaws\.com$/.test(cluster.host) ||
        cluster.port !== 3306 || !Number.isSafeInteger(cluster.pool) || cluster.pool < 5 || cluster.pool > 1500 ||
        !cluster.ca || seen.has(cluster.host) || seen.has(cluster.serviceId)) throw Error("invalid private cluster");
    seen.add(cluster.host); seen.add(cluster.serviceId);
  }
  return config;
}

export class Cloudflare {
  constructor(config, token, store, fetcher = fetch) {
    this.config = settings(config);
    if (!token?.trim()) throw Error("missing provider credential");
    this.account = "/accounts/" + config.account;
    this.zone = "/zones/" + config.zone;
    this.store = store;
    this.token = token;
    this.fetch = fetcher;
  }

  async request(path, { method = "GET", body, missing = false } = {}) {
    const response = await this.fetch(endpoint + path, {
      method, redirect: "error", signal: AbortSignal.timeout(60000),
      headers: { Authorization: "Bearer " + this.token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (missing && response.status === 404) return null;
    if (!response.ok) throw Error("provider request failed");
    const data = await response.json();
    if (data?.success !== true || !data.result) throw Error("incomplete provider response");
    return data;
  }

  async api(path, options) {
    const data = await this.request(path, options);
    if (!data) return null;
    const info = data.result_info;
    if (info?.total_pages > 1 || info?.cursor || info?.cursors?.after) throw Error("incomplete provider response");
    return data.result;
  }

  // Hyperdrive uses page numbers. Workers routes can return opaque cursors.
  // Preserve the exact filter and fail closed if the inventory changes in flight.
  async list(path) {
    const all = [], ids = new Set(), cursors = new Set();
    const invalid = () => { throw Error("incomplete provider inventory"); };
    let next = path, expected, pages, mode;
    for (let page = 1; page <= 1000; page++) {
      const { result, result_info: info = {} } = await this.request(next);
      if (!Array.isArray(result) || !info || typeof info !== "object") invalid();
      for (const n of [info.page, info.per_page, info.total_count, info.total_pages, info.count])
        if (n != null && (!Number.isSafeInteger(n) || n < 0)) invalid();
      if ((info.count != null && info.count !== result.length) ||
          (info.page != null && info.page !== page) ||
          (info.total_count != null && expected != null && info.total_count !== expected) ||
          (info.total_pages != null && pages != null && info.total_pages !== pages)) invalid();
      expected ??= info.total_count;
      pages ??= info.total_pages;
      for (const row of result) {
        if (row?.id != null) {
          if (ids.has(row.id)) invalid();
          ids.add(row.id);
        }
        all.push(row);
      }
      const cursor = info.cursor || info.cursors?.after;
      const more = pages != null ? page < pages : expected != null && all.length < expected;
      if (expected != null && (all.length > expected || (all.length === expected && (more || cursor)))) invalid();
      if (!more && !cursor) {
        if (expected != null && all.length !== expected) invalid();
        return all;
      }
      if (result.length === 0) invalid();
      const query = new URLSearchParams();
      if (cursor) {
        if (mode === "page" || typeof cursor !== "string" || cursors.has(cursor)) invalid();
        mode = "cursor";
        cursors.add(cursor);
        query.set("cursor", cursor);
      } else {
        if (mode === "cursor" || (!pages && (!info.per_page || info.page == null))) invalid();
        mode = "page";
        query.set("page", String(page + 1));
      }
      next = path + (path.includes("?") ? "&" : "?") + query;
    }
    invalid();
  }

  async checkCluster(id) {
    const c = this.config.clusters[id];
    if (!Object.hasOwn(this.config.clusters, id)) throw Error("unknown placement");
    const service = await this.api(this.account + "/connectivity/directory/services/" + c.serviceId);
    if (service.type !== "tcp" || service.app_protocol !== "mysql" || service.tcp_port !== c.port ||
        service.host?.hostname !== c.host || service.host.resolver_network?.tunnel_id !== c.tunnelId ||
        service.tls_settings?.cert_verification_mode !== "verify_full")
      throw Error("private MySQL service identity or TLS mismatch");
    return c;
  }

  async ensureDrive(job, id, password) {
    const c = await this.checkCluster(id);
    const path = this.account + "/hyperdrive/configs";
    const name = workerName(job, id);
    const known = this.store.state.drives[id];
    if (!known) {
      const configs = await this.list(path);
      if (configs.some(conf => conf.name === name) || configs.length >= this.config.maxConfigs)
        throw Error("duplicate Hyperdrive or no capacity");
      const result = await this.api(path, { method: "POST", body: { name,
        origin: { scheme: "mysql", service_id: c.serviceId, user: job.db_user, database: job.database, password },
        caching: { disabled: true }, origin_connection_limit: c.pool } });
      if (!cfid(result.id)) throw Error("invalid Hyperdrive id");
      this.store.update({ drives: { ...this.store.state.drives, [id]: result.id } });
    }
    const drive = this.store.state.drives[id];
    if (!cfid(drive)) throw Error("invalid drive");
    const actual = await this.api(path + "/" + drive);
    const o = actual.origin;
    if (actual.name !== name || o?.service_id !== c.serviceId || o.scheme !== "mysql" || o.database !== job.database ||
        o.user !== job.db_user || !actual.caching?.disabled || actual.origin_connection_limit !== c.pool)
      throw Error("Hyperdrive placement mismatch");
    return drive;
  }

  async bucket(job) {
    const path = this.account + "/r2/buckets/" + job.bucket;
    const old = await this.api(path, { missing: true });
    if (!old) {
      if (this.store.state.bucket) throw Error("missing workspace bucket");
      const result = await this.api(this.account + "/r2/buckets", { method: "POST", body: { name: job.bucket } });
      if (result.name !== job.bucket || !result.creation_date) throw Error("unknown bucket response");
      this.store.update({ bucket: { name: job.bucket, created: result.creation_date } });
    }
    const bucket = old || await this.api(path);
    const recorded = this.store.state.bucket;
    if (recorded?.name !== job.bucket || bucket.name !== job.bucket || bucket.creation_date !== recorded.created)
      throw Error("unrecognized bucket");
    const managed = await this.api(path + "/domains/managed");
    const custom = await this.api(path + "/domains/custom");
    if (managed.enabled !== false || custom.domains?.length !== 0) throw Error("workspace bucket must be private");
  }

  async own(name, required = false) {
    const data = await this.api(this.account + "/workers/scripts/" + name + "/settings", { missing: true });
    if (!data && !required) return;
    if (!data?.bindings?.some(b => b.name === "BLASTO_CLOUD_INSTALLATION" && b.type === "plain_text" &&
        b.text === this.store.state.marker)) throw Error("unrecognized Worker");
  }

  async preflight(job) {
    const zone = await this.api(this.zone);
    if (zone.name !== "blasto.dev" || zone.status !== "active" || zone.account?.id !== this.config.account)
      throw Error("unexpected zone or account");
    const tls = await this.api(this.zone + "/settings/always_use_https");
    if (tls.value !== "on") throw Error("HTTPS redirect required");
    const certs = await this.list(this.zone + "/ssl/certificate_packs?status=all");
    const records = name => this.list(this.zone + "/dns_records?name=" + encodeURIComponent(name));
    for (const origin of Object.values(job.origins)) {
      const host = new URL(origin).hostname;
      const wildcard = "*" + host.slice(host.indexOf("."));
      if (!certs.some(p => p.status === "active" && p.hosts?.some(h => h === host || h === wildcard)))
        throw Error("missing active certificate for the nested hostname");
      const exact = await records(host);
      const dns = exact.length ? exact : await records(wildcard);
      const targets = dns.filter(d => ["A", "AAAA", "CNAME"].includes(d.type));
      if (!targets.length || targets.some(d => d.proxied !== true)) throw Error("proxied DNS required");
    }
    for (const name of [...job.price.products, "gateway", "maintenance"]) await this.own(workerName(job, name));
    await this.routes(job, "check");
  }

  async routes(job, mode) {
    if (!["check", "maintenance", "serve"].includes(mode)) throw Error("invalid route operation");
    const path = this.zone + "/workers/routes";
    const routes = await this.list(path);
    const hold = workerName(job, "maintenance");
    const changes = [];
    for (const [app, origin] of Object.entries(job.origins)) {
      const host = new URL(origin).hostname;
      const pattern = route(host);
      const found = routes.filter(r => r.pattern.replace(/^https?:\/\//i, "").toLowerCase().startsWith(host + "/"));
      const old = found[0], live = publicName(job, app);
      if (found.length > 1 || (old && (old.pattern !== pattern || !cfid(old.id) || ![hold, live].includes(old.script))))
        throw Error("foreign or conflicting route");
      if (mode === "check") continue;
      const script = mode === "maintenance" ? hold : live;
      await this.own(script, true);
      if (old?.script !== script) changes.push({ old, pattern, script });
    }
    for (const { old, pattern, script } of changes) {
      const result = await this.api(path + (old ? "/" + old.id : ""), { method: old ? "PUT" : "POST", body: { pattern, script } });
      if (!cfid(result.id)) throw Error("no route confirmation");
    }
    if (mode !== "check") {
      const actual = await this.list(path);
      for (const [app, origin] of Object.entries(job.origins)) {
        const target = mode === "maintenance" ? hold : publicName(job, app);
        if (!actual.some(r => r.pattern === route(new URL(origin).hostname) && r.script === target))
          throw Error("route verification failed");
      }
    }
  }
}
