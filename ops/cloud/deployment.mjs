// Assemble reviewed stack-installer packages. This module runs in the
// operator process only. The Workers see scoped bindings and per-job keys.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync, lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { adminOrigin, workerName } from "./directory.mjs";

const require = createRequire(import.meta.url);

export function packageHash(dir) {
  const hash = createHash("sha256");
  if (!lstatSync(dir).isDirectory()) throw Error("expected a package directory");
  for (const path of readdirSync(dir, { recursive: true }).sort()) {
    const file = join(dir, path);
    const stat = lstatSync(file);
    if (stat.isDirectory()) continue;
    if (!stat.isFile() || /\.(?:map|ts|pem|key|blasto)$/i.test(path) || /(^|\/)\.(?:env|dev\.vars)/i.test(path))
      throw Error("unexpected source, link or credential in package");
    hash.update(JSON.stringify([path, stat.size])).update(readFileSync(file));
  }
  return hash.digest("hex");
}

export function packages(config, job) {
  const loaded = {};
  for (const app of [...job.price.products, "gateway"]) {
    const dir = resolve(config.packages, app);
    if (packageHash(dir) !== config.digests[app]) throw Error("bundle digest mismatch");
    const manifest = JSON.parse(readFileSync(join(dir, "blasto-package.json"), "utf8"));
    const variant = manifest.variants?.hyperdrive;
    if (manifest.schema !== "blasto.stack.package.v1" || manifest.id !== app || variant?.dir !== "hyperdrive" ||
        !/^[a-zA-Z0-9_.-]+\.(?:m?js)$/.test(variant.main) || !lstatSync(join(dir, variant.dir, variant.main)).isFile() ||
        (variant.config.assets && variant.config.assets.directory !== "assets")) throw Error("missing hyperdrive package");
    loaded[app] = { variant, dir };
  }
  return loaded;
}

export function installer(dir) {
  if (!isAbsolute(dir)) throw Error("expected local stack-installer path");
  const engine = name => require(join(dir, "src/engine", name + ".js"));
  return { ...engine("services"), ...engine("cloudflare"), ...engine("owners") };
}

export function deployment({ job, cluster, drive, config, stack, store, packs }) {
  const { account, emailFrom, publicKey } = config;
  const secret = key => store.secret(key);
  const settings = stack.workerSettings({ grant: { license: { key: job.license_key, public_key: publicKey,
    tenant_id: job.id, server: adminOrigin } }, database: "hyperdrive", accountId: account, secret,
    urls: { ...job.origins, admin: adminOrigin } });
  const marker = { BLASTO_CLOUD_INSTALLATION: store.state.marker };
  const gateway = { BLASTO_GATEWAY_SECRET: secret("gateway") };
  const name = app => workerName(job, app);
  const plan = [];
  for (const app of ["core", ...job.price.products.filter(a => a !== "core")]) {
    const { vars, secrets } = settings[app];
    delete secrets.BLASTO_INVITE_CODES;
    delete secrets.BLASTO_INVITE_SERVICE_SECRET;
    Object.assign(vars, marker);
    if (app === "core") {
      Object.assign(vars, { BLASTO_CLOUD_ID: job.id, BLASTO_SERVE_FROM: "managed", BLASTO_CLOUD_CLUSTER: cluster,
        EMAIL_PROVIDER: "cloudflare", EMAIL_FROM: emailFrom });
      Object.assign(secrets, gateway);
    }
    const worker = stack.workerConfig({ id: app, accountId: account, ...packs[app], database: "hyperdrive",
      databaseId: drive, vars, r2: job.bucket, sendEmail: app === "core" });
    worker.name = name(app);
    if (app !== "core") worker.services = [{ binding: "CORE", service: name("gateway") }];
    // Release packages are portable. Never keep example or self-hosted bindings.
    if (worker.d1_databases || worker.workers_dev !== false || worker.preview_urls !== false ||
        worker.upload_source_maps !== false || worker.r2_buckets?.[0]?.bucket_name !== job.bucket ||
        worker.hyperdrive?.[0]?.id !== drive || worker.vars.LICENSE_TENANT_ID !== job.id ||
        (app !== "core" && worker.vars.CORE_SSO_URL !== job.origins.core) ||
        (app === "core" && !worker.durable_objects?.bindings?.some(b => b.name === "CORE_STATE")))
      throw Error("unsafe stack package");
    for (const key of ["BLASTO_INVITE_CODES", "BLASTO_INVITE_SERVICE_SECRET", "BLASTO_LICENSE_KEY", "CORE_API_TOKEN"])
      delete worker.vars[key];
    // Disable automatic request logs. Keep provisioning output free of credentials, customer URLs and payloads.
    worker.observability = { enabled: false };
    plan.push({ app, worker, secrets });
    if (app === "core") {
      const { variant, dir } = packs.gateway;
      const base = join(dir, variant.dir);
      plan.push({ app: "gateway", worker: { name: name("gateway"), account_id: account,
        main: join(base, variant.main), base_dir: base, no_bundle: true, find_additional_modules: true,
        compatibility_date: variant.config.compatibility_date, rules: variant.config.rules,
        workers_dev: false, preview_urls: false, upload_source_maps: false, observability: { enabled: false },
        vars: { ...marker, CORE_PUBLIC_ORIGIN: job.origins.core, CORE_SAFETY_MODE: "enforce",
          CORE_SAFETY_FAIL_MODE: "closed", CORE_SAFETY_LAYER2_BACKEND: "workers-ai-llama-guard-3-8b" },
        services: [{ binding: "CORE_SERVICE", service: name("core") }], ai: { binding: "AI" } }, secrets: gateway });
    }
  }
  return plan;
}

export function maintenance(job, plan) {
  const gw = plan.find(item => item.app === "gateway");
  // The gateway returns 503 without a private Core service. It has no data bindings.
  const worker = { ...gw.worker, name: workerName(job, "maintenance") };
  delete worker.services;
  return { app: "maintenance", worker, secrets: gw.secrets };
}

export function wrangler(cli, { worker, secrets }, token, dryRun = true) {
  if (!isAbsolute(cli) || (!dryRun && !token?.trim())) throw Error("missing Wrangler configuration");
  const temp = mkdtempSync(join(tmpdir(), "blasto-operator-"));
  try {
    const config = join(temp, "wrangler.json"), file = join(temp, "secrets.json");
    writeFileSync(config, JSON.stringify(worker), { mode: 0o600 });
    writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
    const args = ["deploy", "--config", config, "--secrets-file", file];
    if (dryRun) args.push("--dry-run");
    execFileSync(cli, args, { cwd: temp, stdio: "ignore", timeout: 180000,
      env: { PATH: process.env.PATH, HOME: temp, TMPDIR: temp, CI: "true", WRANGLER_SEND_METRICS: "false",
        ...(dryRun ? {} : { CLOUDFLARE_API_TOKEN: token }) } });
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

export async function verify({ job, fresh, store, stack, fetcher = fetch }) {
  const urls = job.origins, apps = job.price.products.filter(id => id !== "core");
  const owners = new stack.Owners({ store, fetch: fetcher, sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
  const ready = Error("workspace verification failed");
  await owners.until(ready, urls.core, "/.well-known/openid-configuration",
    { ready: (status, data) => status === 200 && data?.issuer === urls.core });
  if (fresh) {
    const owner = { email: job.email, password: store.secret("bootstrap") };
    await owners.claim(urls.core, owner);
    await owners.completeOwner(urls, owner.email, { name: job.name }, job.id);
    await owners.register(urls, apps);
    const cookie = await owners.signInCore(urls, owner, ready);
    try {
      for (const id of ["core", ...apps])
        await owners.checkApp("cloudflare", id, urls, owner, apps, { coreCookie: cookie, setup: false });
    } finally {
      const out = await owners.request(urls.core, "/auth/logout", { cookie, body: {} });
      if (out.status >= 300 || out.status < 200) throw ready;
    }
  } else {
    for (const app of apps) await owners.checkHealth("cloudflare", app, urls, {}, apps);
  }
  const profile = await owners.askCore(urls, "/api/users/owner", { accepts: data => data?.id === "owner" });
  if (fresh && profile.email !== job.email) throw ready;
  const storage = await owners.askCore(urls, "/api/storage/config");
  if (storage.config?.database !== "hyperdrive" || storage.config.dialect !== "mysql" || storage.config.objects !== "r2")
    throw ready;
}
