// Optional cross-repository contract test. Run with the website checkout next
// to admin. Both services run in this process. No requests leave the fixture.
import assert from "node:assert/strict";
import { register } from "node:module";
import { randomUUID, createHmac } from "node:crypto";
import { handleBillingApi } from "../../../../website/billing-api.mjs";

register("../../../scripts/loader.mjs", import.meta.url);
const { AdminDO } = await import("../../../src/index.ts");
const day = 86400;
const now = () => Math.floor(Date.now() / 1000);
export const trial = {
  invite_code: "CI-TEST", email: "test@example.org", name: "Ana", company: "Acme", selection: "vibe",
  seats: 5, total_cents: 24300, hosting: "cloud", slug: "Acme",
};

export function local(t, signing = {}) {
  const site = {
    BLASTO_ADMIN_URL: "https://admin.example.org", BLASTO_INVITE_SERVICE_SECRET: randomUUID(),
    BLASTO_ADMIN_API_KEY: randomUUID(), IDENTITY_PEPPER: randomUUID(),
    TURNSTILE_SITE_KEY: "site-key", TURNSTILE_SECRET_KEY: randomUUID(),
    STRIPE_SECRET_KEY: randomUUID(), STRIPE_WEBHOOK_SECRET: randomUUID(), BLASTO_CLOUD_ENABLED: "true",
    STRIPE_CLOUD_BASE_PRODUCT: "prod_base", STRIPE_CLOUD_USER_PRODUCT: "prod_user",
    BLASTO_CLOUD_SERVICE_SECRET: randomUUID(),
  };
  const sent = [], forms = [], records = new Map();
  let drop = "";
  const env = {
    ...signing,
    BLASTO_INVITE_SERVICE_SECRET: site.BLASTO_INVITE_SERVICE_SECRET,
    BLASTO_CLOUD_ENABLED: "true", BLASTO_CLOUD_CHECKOUT_ENABLED: "true",
    BLASTO_CLOUD_SERVICE_SECRET: site.BLASTO_CLOUD_SERVICE_SECRET, BLASTO_CLOUD_OPERATOR_SECRET: randomUUID(),
    BLASTO_CLOUD_CLUSTERS: "a:1,b:5", BLASTO_ADMIN_API_KEY: site.BLASTO_ADMIN_API_KEY,
    EMAIL_FROM: "admin@blasto.dev", EMAIL: { async send(mail) { sent.push(mail); } },
  };
  const storage = {
    transactionSync: fn => fn(),
    kv: {
      get: k => structuredClone(records.get(k)), put: (k, v) => records.set(k, structuredClone(v)),
      delete: k => records.delete(k),
      list: ({ prefix }) => structuredClone([...records].filter(([k]) => k.startsWith(prefix)).reverse()),
    },
  };
  let pending = Promise.resolve(), session;
  const admin = new AdminDO({
    storage,
    blockConcurrencyWhile(fn) {
      const result = pending.then(fn);
      pending = result.then(() => {}, () => {});
      return result;
    },
  }, env);
  t.mock.method(globalThis, "fetch", async (url, params = {}) => {
    const { origin, pathname } = new URL(url);
    if (origin === site.BLASTO_ADMIN_URL) {
      const res = await admin.fetch(new Request(url, params));
      if (res.ok && drop === pathname) {
        drop = "";
        throw Error("simulated lost reply after commit");
      }
      return res;
    }
    if (origin === "https://challenges.cloudflare.com" && pathname === "/turnstile/v0/siteverify")
      return Response.json({ success: true, hostname: "blasto.dev", action: new URLSearchParams(params.body).get("response") });
    if (origin !== "https://api.stripe.com") throw Error("unexpected fixture origin");
    forms.push(Object.fromEntries(new URLSearchParams(params.body)));
    const invoice = { id: "in_acme", status: "open", amount_due: 233280, currency: "usd" };
    switch (pathname) {
      case "/v1/checkout/sessions": return Response.json({ id: "cs_test_acme_local", url: "https://checkout.stripe.test/session" });
      case "/v1/checkout/sessions/cs_test_acme_local": return Response.json(session);
      case "/v1/customers": return Response.json({ id: "cus_acme" });
      case "/v1/products": return Response.json({ id: "prod_acme" });
      case "/v1/subscriptions": return Response.json({ id: "sub_invoice", latest_invoice: invoice });
      case "/v1/invoices/in_acme/send": return Response.json({ ...invoice,
        hosted_invoice_url: "https://invoice.stripe.test/order", due_date: now() + 30 * day });
      default: throw Error("unexpected fixture operation");
    }
  });
  async function call(path, body, status = 200) {
    const request = new Request("https://blasto.dev/api/" + path, body ? {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ "cf-turnstile-response": path.endsWith("/trial") ? "trial" : "signup", ...body }),
    } : {});
    const response = await handleBillingApi(request, site);
    assert.equal(response.status, status, path);
    return response.json();
  }
  async function operator(method, body) {
    const request = new Request(site.BLASTO_ADMIN_URL + "/api/v1/cloud/" + method, {
      method: "POST", body: JSON.stringify(body),
      headers: { "X-Blasto-Service-Secret": env.BLASTO_CLOUD_OPERATOR_SECRET, "Content-Type": "application/json" },
    });
    const result = await admin.fetch(request);
    assert.equal(result.status, 200, method);
    return result.json();
  }
  async function webhook(type, object, created = now(), status = 200) {
    const raw = JSON.stringify({ id: randomUUID(), type, created, data: { object } });
    const timestamp = now();
    const signature = createHmac("sha256", site.STRIPE_WEBHOOK_SECRET).update(timestamp + "." + raw).digest("hex");
    const result = await handleBillingApi(new Request("https://blasto.dev/api/webhooks/stripe", {
      method: "POST", headers: { "Stripe-Signature": "t=" + timestamp + ",v1=" + signature }, body: raw,
    }), site);
    assert.equal(result.status, status, type);
  }
  async function issueInvite(max_uses = 1) {
    const post = (path, body, cookie = "") => admin.fetch(new Request(site.BLASTO_ADMIN_URL + "/api/" + path, {
      method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", cookie },
    }));
    const setup = await post("auth/setup", { username: "owner", password: randomUUID() });
    assert.equal(setup.status, 200);
    const res = await post("v1/admin/invites", { code: trial.invite_code, max_uses }, setup.headers.get("set-cookie").split(";")[0]);
    assert.equal(res.status, 200);
    const id = (await res.json()).data.invite.id;
    return () => records.get("invite:" + id);
  }
  return { issueInvite, loseReply: path => { drop = path; }, call, operator, webhook, job: async id => (await operator("job", { id })).job,
    admin, records, sent, forms, setSession: data => { session = data; } };
}
