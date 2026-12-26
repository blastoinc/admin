import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("../scripts/loader.mjs", import.meta.url);
const { AdminDO } = await import("../src/index.ts");
const { verifyManifest } = await import("../src/licensing.ts");
const { DatabaseSync } = await import("node:sqlite").catch(() => ({}));

const secret = "free-service-test";
const pepper = "machine-pepper-test";
const hex = (n) => n.toString(16).padStart(64, "0");

function storage() {
  const db = new DatabaseSync(":memory:");
  let map = new Map();
  const kv = {
    get: (k) => structuredClone(map.get(k)),
    put: (k, v) => map.set(k, structuredClone(v)),
    delete: (k) => map.delete(k),
    list: ({ prefix }) => Array.from(map).filter(([k]) => k.startsWith(prefix)),
  };
  return {
    kv,
    sql: {
      exec(query, ...args) {
        const rows = db.prepare(query).all(...args);
        return { toArray: () => rows };
      },
    },
    transactionSync(fn) {
      const before = structuredClone(map);
      db.exec("BEGIN");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (e) {
        db.exec("ROLLBACK");
        map = before;
        throw e;
      }
    },
  };
}

async function keys() {
  const pair = await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]);
  const exportKey = async (format, key) =>
    Buffer.from(await crypto.subtle.exportKey(format, key)).toString("base64");
  return {
    LICENSE_ED25519_PRIVATE_KEY: await exportKey("pkcs8", pair.privateKey),
    LICENSE_ED25519_PUBLIC_KEY: await exportKey("spki", pair.publicKey),
    pub: await exportKey("spki", pair.publicKey),
  };
}

function client(env = {}) {
  const state = {
    storage: storage(),
    waitUntil() {},
    blockConcurrencyWhile: (fn) => fn(),
  };
  const app = new AdminDO(state, {
    BLASTO_FREE_SERVICE_SECRET: secret,
    MACHINE_PEPPER: pepper,
    LICENSE_SIGNING_SECRET: "test-only",
    ...env,
  });
  async function api(path, { body, method, status = 200, headers = {}, query = "" } = {}) {
    const response = await app.fetch(new Request("https://admin.blasto.dev/api/" + path + query, {
      method: method ?? (body ? "POST" : "GET"),
      headers: {
        "X-Blasto-Service-Secret": secret,
        "Content-Type": "application/json",
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    }));
    const data = await response.json();
    assert.equal(response.status, status, path + " " + (data.error ?? ""));
    return data;
  }
  let cookie = "";
  async function owner(path, body, status = 200, method = body ? "POST" : "GET") {
    const response = await app.fetch(new Request("https://admin.blasto.dev/api/" + path, {
      method,
      headers: { cookie, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    }));
    const data = await response.json();
    assert.equal(response.status, status, path + " " + (data.error ?? ""));
    const header = response.headers.get("set-cookie");
    if (header) cookie = header.split(";")[0];
    return data;
  }
  return { api, owner, storage: state.storage };
}

const grantBody = (n, extra = {}) => ({
  email: `free${n}@example.org`,
  email_hash: hex(n),
  phone_hash: hex(1000 + n),
  ip_hash: hex(2000 + n),
  asn: 64500,
  hosting: false,
  ...extra,
});

if (DatabaseSync) {
  test("Blasto Free grants, computer binding, limits and signed caps", async () => {
    const signing = await keys();
    const { api, storage: store } = client(signing);

    await api("v1/free-premium/grant", {
      body: grantBody(1),
      status: 401,
      headers: { "X-Blasto-Service-Secret": "" },
    });
    await api("v1/free-premium/grant", {
      body: grantBody(1),
      status: 401,
      headers: { Origin: "https://blasto.dev" },
    });

    const first = await api("v1/free-premium/grant", { body: grantBody(1) });
    assert.equal(first.license.plan, "free");
    assert.equal(first.grant.status, "active");
    assert.equal(first.grant.machine_status, "unbound");
    assert.equal(first.grant.caps.daily_jobs, 50);
    assert.equal(first.grant.caps.burst_jobs_10m, 10);
    assert.equal(first.grant.caps.max_concurrent_jobs, 2);
    assert.equal(first.grant.caps.machine_transfer_cooldown_days, 90);
    assert.ok(first.license_key);

    assert.equal((await api("v1/free-premium/grant", { body: grantBody(1), status: 409 })).error, "FREE_EMAIL_CLAIMED");
    assert.equal((await api("v1/free-premium/grant", {
      body: grantBody(2, { phone_hash: grantBody(1).phone_hash }),
      status: 409,
    })).error, "FREE_PHONE_CLAIMED");

    const bound = await api("v1/free-premium/machine", {
      body: { tenant_id: first.tenant_id, machine_hash: "computer-a" },
    });
    assert.equal(bound.action, "bind");
    assert.equal(bound.machine_bound, true);
    const again = await api("v1/free-premium/machine", {
      body: { license_id: first.license.id, machine_hash: "computer-a" },
    });
    assert.equal(again.action, "refresh");

    const moved = await api("v1/free-premium/machine", {
      body: { tenant_id: first.tenant_id, machine_hash: "computer-b" },
    });
    assert.equal(moved.action, "transfer");
    const wait = await api("v1/free-premium/machine", {
      body: { tenant_id: first.tenant_id, machine_hash: "computer-c" },
      status: 409,
    });
    assert.equal(wait.error, "FREE_TRANSFER_WAIT");
    assert.match(wait.message, /You can move Blasto Free to a different computer on /);
    assert.ok(wait.next_transfer_at);
    assert.equal(wait.message.includes("—"), false);

    const second = await api("v1/free-premium/grant", { body: grantBody(2) });
    const claimed = await api("v1/free-premium/machine", {
      body: { tenant_id: second.tenant_id, machine_hash: "computer-b" },
      status: 409,
    });
    assert.equal(claimed.error, "machine_already_claimed");
    assert.equal(claimed.code, "machine_already_claimed");

    const status = await api("v1/free-premium/status", {
      query: "?tenant_id=" + first.tenant_id,
    });
    assert.equal(status.status, "active");
    assert.equal(status.machine_status, "bound");
    assert.ok(status.next_transfer_at);

    const checkin = await api("v1/licenses/checkin", {
      body: { license_key: first.license_key, machine_hash: "computer-b" },
      headers: { "X-Blasto-Service-Secret": "" },
    });
    const signed = await verifyManifest(checkin.signed, signing.pub);
    assert.deepEqual(signed.entitlements.free_premium_caps, {
      daily_jobs: 50,
      burst_jobs_10m: 10,
      max_concurrent_jobs: 2,
      machine_transfer_cooldown_days: 90,
    });

    for (let n = 3; n <= 5; n++)
      await api("v1/free-premium/grant", { body: grantBody(n, { ip_hash: hex(9) }) });
    assert.equal((await api("v1/free-premium/grant", {
      body: grantBody(6, { ip_hash: hex(9) }),
      status: 429,
    })).error, "FREE_IP_VELOCITY");

    for (let n = 10; n < 30; n++)
      await api("v1/free-premium/grant", {
        body: grantBody(n, { hosting: true, asn: 64501, ip_hash: hex(3000 + n) }),
      });
    assert.equal((await api("v1/free-premium/grant", {
      body: grantBody(30, { hosting: true, asn: 64501, ip_hash: hex(3030) }),
      status: 429,
    })).error, "FREE_ASN_VELOCITY");

    store.sql.exec("UPDATE free_premium_grants SET last_machine_transfer_at=? WHERE tenant_id=?",
      Date.now() - 91 * 86400000, first.tenant_id);
    const later = await api("v1/free-premium/machine", {
      body: { tenant_id: first.tenant_id, machine_hash: "computer-c" },
    });
    assert.equal(later.action, "transfer");
  });

  test("revoked licenses and deleted tenants cannot keep a Blasto Free computer", async () => {
    const signing = await keys();
    const { api, owner, storage: store } = client(signing);
    await owner("auth/setup", { username: "owner", password: "test password" });
    const first = await api("v1/free-premium/grant", { body: grantBody(1) });
    await api("v1/free-premium/machine", {
      body: { tenant_id: first.tenant_id, machine_hash: "computer-a" },
    });
    await owner("admin/licenses/" + first.license.id + "/status", { status: "revoked" });
    const revoked = await api("v1/free-premium/status", { query: "?tenant_id=" + first.tenant_id });
    assert.equal(revoked.status, "revoked");
    assert.equal(revoked.machine_bound, false);
    assert.equal((await api("v1/free-premium/machine", {
      body: { tenant_id: first.tenant_id, machine_hash: "computer-b" },
      status: 409,
    })).error, "FREE_GRANT_INACTIVE");

    const second = await api("v1/free-premium/grant", { body: grantBody(2) });
    await api("v1/free-premium/machine", {
      body: { tenant_id: second.tenant_id, machine_hash: "computer-a" },
    });
    await owner("admin/tenants/" + second.tenant_id, undefined, 200, "DELETE");
    const deleted = await api("v1/free-premium/status", { query: "?license_id=" + second.license.id });
    assert.equal(deleted.status, "revoked");
    assert.equal((await api("v1/free-premium/machine", {
      body: { license_id: second.license.id, machine_hash: "computer-c" },
      status: 409,
    })).error, "FREE_GRANT_INACTIVE");
    assert.equal((await api("v1/free-premium/grant", { body: grantBody(1), status: 409 })).error, "FREE_EMAIL_CLAIMED");

    const licensePlan = store.sql.exec("EXPLAIN QUERY PLAN SELECT * FROM free_premium_grants WHERE license_id=?", first.license.id).toArray();
    const tenantPlan = store.sql.exec("EXPLAIN QUERY PLAN SELECT * FROM free_premium_grants WHERE tenant_id=?", first.tenant_id).toArray();
    assert.match(JSON.stringify(licensePlan), /free_premium_license/);
    assert.match(JSON.stringify(tenantPlan), /free_premium_tenant/);
    assert.equal(JSON.stringify(licensePlan).includes("SCAN free_premium_grants"), false);
    assert.equal(JSON.stringify(tenantPlan).includes("SCAN free_premium_grants"), false);
  });

  test("Blasto Free stays unavailable without SQL, pepper or the service secret", async () => {
    const missing = client({ BLASTO_FREE_SERVICE_SECRET: "" });
    assert.equal((await missing.api("v1/free-premium/status", {
      query: "?tenant_id=missing",
      status: 503,
    })).error, "FREE_SERVICE_UNAVAILABLE");
  });
}
