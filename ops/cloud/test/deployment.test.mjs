import assert from "node:assert/strict";
import test from "node:test";
import { config, sample, journal, hex } from "./fixture.mjs";
import { deployment, maintenance, installer, wrangler, verify } from "../deployment.mjs";
import { workerName } from "../directory.mjs";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { register } from "node:module";

register("../../../scripts/loader.mjs", import.meta.url);
const { default: gatewayWorker } = await import("../gateway/worker.js");

const path = process.env.LOCAL_CLOUD_INSTALLER || fileURLToPath(new URL("../../../../stack-installer", import.meta.url));
test("workspace-specific stack-installer bindings, independent R2 and gateway, with no private administrator credentials",
  { skip: !existsSync(path) && "set LOCAL_CLOUD_INSTALLER to the reviewed stack-installer checkout" }, t => {
    const stack = installer(path);
    for (const job of [sample(), sample(["core", "command-center", "vibe"])]) {
      const { store } = journal(t, job);
      const cfg = config();
      const drive = hex();
      const packs = Object.fromEntries([...job.price.products, "gateway"].map(app => [app, { dir: "/packages/" + app,
        variant: { main: "index.js", dir: "hyperdrive", config: { compatibility_date: "2026-01-01",
          ...(app === "core" && { durable_objects: { bindings: [{ name: "CORE_STATE", class_name: "ForemanState" }] } }) } } }]));
      const plan = deployment({ job, cluster: "a", store, config: cfg, drive, packs, stack });
      assert.equal(plan.length, job.price.products.length + 1);
      const [core, gateway] = plan;
      assert.equal(core.worker.vars.BLASTO_CLOUD_CLUSTER, "a");
      assert.equal(core.worker.vars.BLASTO_SERVE_FROM, "managed");
      assert.equal(core.worker.vars.BLASTO_PUBLIC_URL, job.origins.core);
      assert.equal(core.worker.send_email[0].name, "EMAIL");
      assert.equal(core.worker.services, undefined);
      assert.equal(gateway.worker.ai, undefined);
      assert.equal(gateway.worker.services[0].service, core.worker.name);
      assert.equal(gateway.secrets.BLASTO_GATEWAY_SECRET, core.secrets.BLASTO_GATEWAY_SECRET);
      assert.equal(maintenance(job, plan).worker.services, undefined);
      for (const { app, worker, secrets } of plan) {
        assert.equal(worker.name, workerName(job, app));
        assert.equal(worker.workers_dev, false);
        assert.equal(worker.preview_urls, false);
        assert.equal(worker.upload_source_maps, false);
        assert.ok(!JSON.stringify(worker).includes(job.license_key));
        assert.equal(secrets.BLASTO_INVITE_CODES, undefined);
        assert.equal(secrets.BLASTO_INVITE_SERVICE_SECRET, undefined);
        if (app === "gateway") continue;
        assert.equal(worker.r2_buckets[0].bucket_name, job.bucket);
        assert.equal(worker.hyperdrive[0].id, drive);
        assert.equal(secrets.BLASTO_LICENSE_KEY, job.license_key);
        if (app !== "core") {
          assert.equal(worker.services[0].service, gateway.worker.name);
          assert.equal(worker.vars.CORE_SSO_URL, job.origins.core);
          assert.equal(secrets.BLASTO_GATEWAY_SECRET, undefined);
        }
      }
    }
  });

test("an activation checks discovery, claim, registration, every entitled app and storage and closes the session", async t => {
  const job = sample(), { store } = journal(t, job);
  const checked = [];
  class Fake {
    async until(error, url, path, opts) {
      assert.ok(opts.ready(200, { issuer: job.origins.core }));
      assert.ok(!opts.ready(200, { issuer: "https://other.core.blasto.dev" }));
      assert.equal(path, "/.well-known/openid-configuration");
    }
    async claim(origin, owner) { assert.equal(owner.email, job.email); assert.equal(owner.password, store.secrets.bootstrap); }
    async completeOwner(urls, email, account, tenant) { assert.equal(tenant, job.id); }
    async register(urls, apps) { assert.ok(!apps.includes("admin")); }
    async signInCore() { return "fixture"; }
    async checkApp(target, app, urls, owner, apps, options) { assert.equal(options.coreCookie, "fixture"); checked.push(app); }
    async request(url, path) { assert.equal(path, "/auth/logout"); checked.push("logout"); return { status: 200 }; }
    async askCore(urls, path) { return path.endsWith("owner") ? { id: "owner", email: job.email } :
      { config: { database: "hyperdrive", dialect: "mysql", objects: "r2" } }; }
  }
  await verify({ job, fresh: true, store, stack: { Owners: Fake } });
  assert.deepEqual(checked, [...job.price.products, "logout"]);
  Fake.prototype.checkApp = async () => { throw Error("SSO"); };
  await assert.rejects(verify({ job, fresh: true, store, stack: { Owners: Fake } }), /SSO/);
  assert.deepEqual(checked.slice(-2), ["logout", "logout"]);
});

test("the gateway replaces a caller's proof, keeps the request and closes without Core or its secret", async () => {
  const seen = [];
  const env = { BLASTO_GATEWAY_SECRET: hex(), CORE_SERVICE: { async fetch(request) {
    seen.push(request);
    return new Response("core", { status: 302, headers: { location: "/next" } });
  } } };
  const send = bindings => gatewayWorker.fetch(new Request("https://alpha.core.blasto.dev/api/jobs?a=1", { method: "POST",
    headers: { "X-Blasto-Gateway": "caller", Authorization: "Bearer fixture" }, body: "payload" }), bindings);
  const response = await send(env);
  assert.deepEqual([response.status, response.headers.get("location")], [302, "/next"]);
  const [request] = seen;
  assert.equal(request.url, "https://alpha.core.blasto.dev/api/jobs?a=1");
  assert.equal(request.method, "POST");
  assert.equal(request.redirect, "manual");
  assert.equal(request.headers.get("X-Blasto-Gateway"), env.BLASTO_GATEWAY_SECRET);
  assert.equal(request.headers.get("Authorization"), "Bearer fixture");
  assert.equal(await request.text(), "payload");
  for (const missing of ["CORE_SERVICE", "BLASTO_GATEWAY_SECRET"])
    assert.equal((await send({ ...env, [missing]: undefined })).status, 503);
  assert.equal(seen.length, 1);
});

test("Wrangler defaults to local dry-run and requires credentials to deploy", () => {
  const spec = { worker: { name: "fixture" }, secrets: {} };
  assert.throws(() => wrangler("/never-run", spec, "", false), /missing Wrangler/);
  assert.throws(() => wrangler("untrusted", spec, ""), /missing Wrangler/);
});
