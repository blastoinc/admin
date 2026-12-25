import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { register } from "node:module";

register("../scripts/loader.mjs", import.meta.url);
const { invoke } = await import("../src/blasto-runtime.ts");
const { default: worker, AdminDO } = await import("../src/index.ts");
const { call, Failure, rule } = await import("../src/rules.ts");
const { licenseStates } = await import("../src/licensing.ts");
const { availability, catalog, change, initialBilling } = await import("../src/billing.ts");
const { negotiatedLanguage } = await import("../src/languages.ts");

test("WASI runs isolated commands, normalizes inputs and rejects malformed arguments", () => {
  assert.equal(invoke("locale", "ES-mx"), "es");
  assert.equal(invoke("email", " María@Example.org "), "maría@example.org");
  assert.equal(invoke("email", "a@b"), "");
  assert.equal(invoke("invite", "test_1"), "TEST_1");
  // Non-ASCII letters must not pass invite validation (Kelvin sign U+212A lowercases to "k").
  assert.equal(invoke("invite", "BLASTO-K1"), "");
  assert.equal(invoke("invite", "blasto-K-1234"), "");
  assert.equal(invoke("invite", "BLASTO-K1"), "BLASTO-K1");
  assert.equal(invoke("slug", "core"), "false");
  assert.throws(() => invoke("email", "bad\0@example.org"));
  assert.throws(() => invoke("quote", "{}"));
  assert.equal(JSON.parse(invoke("health")).ok, true);
  const defaults = JSON.parse(invoke("page", JSON.stringify({
    page: "", page_size: "", limit: "", total: "0",
  })));
  assert.equal(defaults.ok, true);
  assert.equal(defaults.page, 1);
  assert.equal(defaults.page_size, 25);
  assert.equal(defaults.total_pages, 0);
  const second = JSON.parse(invoke("page", JSON.stringify({
    page: "2", page_size: "10", limit: "", total: "26",
  })));
  assert.equal(second.offset, 10);
  assert.equal(second.has_prev, true);
  assert.equal(second.has_next, true);
  assert.equal(JSON.parse(invoke("page", JSON.stringify({
    page: "1", page_size: "10", limit: "20", total: "26",
  }))).ok, false);
  assert.equal(JSON.parse(invoke("page", JSON.stringify({
    page: "01", page_size: "", limit: "", total: "1",
  }))).ok, false);
  const mail = JSON.parse(invoke("inviteMail", JSON.stringify({
    language: "es", to: "guest@example.org", code: "BLASTO-TEST",
    url: "https://blasto.dev", expiry: "",
  })));
  assert.equal(mail.ok, true);
  assert.equal(mail.subject, "Su código de invitación de Blasto");
  assert.ok(mail.text.includes("BLASTO-TEST"));
  assert.equal(JSON.parse(invoke("mailStatus", JSON.stringify({
    language: "en", attempted: true, delivery: "outbox",
  }))).email_error, "The invite was saved, but the email could not be sent.");
  assert.equal(JSON.parse(invoke("mailStatus", JSON.stringify({
    language: "en", attempted: false, delivery: "",
  }))).email_error, "");
  assert.equal(JSON.parse(invoke("switcherCatalog")).map(app => app.id).join(","),
    "command-center,core,vibe,pulse,bots,admin");
  const rows = invoke("switcherMenuRows", JSON.stringify({ menu: true, apps: [] }));
  assert.equal([...rows.matchAll(/data-blasto-app="([^"]+)"/g)].map(match => match[1]).join(","),
    "command-center,core,vibe,pulse,bots,admin");
  assert.equal(invoke("switcherHostSuffix", "localhost"), "blasto.dev");
  assert.equal(invoke("siblingOrigin", JSON.stringify({
    id: "command-center", hostname: "admin.dev.blasto.dev",
  })), "https://command.dev.blasto.dev");
  assert.equal(invoke("switcherOrigin", JSON.stringify({
    value: "https://TEAM.test:8443/path", local: false,
  })), "https://team.test:8443");
});

test("WASI applies annual rounding per product before a computed bundle discount", () => {
  const result = JSON.parse(
    invoke(
      "quote",
      JSON.stringify({
        tier: "solo",
        annual: true,
        discount: 20,
        rates: [
          { monthly: 101, discount: 20 },
          { monthly: 200, discount: 10 },
        ],
        bundleDiscount: 15,
        enterpriseUnit: 70800,
        seats: 1,
        minimum: 25,
        floor: 0,
        platform: 0,
        baseWorkers: 0,
        perSeat: 2,
        packs: 0,
        packSize: 5,
        packPrice: 2500,
        setup: { tier: "none", standard: 750000, custom: 1500000 },
      }),
    ),
  );
  assert.equal(result.subtotal_cents, 2661);
});

test("Worker serves health, dispatches discovery and requires an owner for quotes", async () => {
  const origin = "https://admin.blasto.dev";
  const health = await worker.fetch(new Request(origin + "/healthz"), {});
  assert.deepEqual(await health.json(), { ok: true, service: "blasto-admin" });
  const map = new Map();
  const storage = {
    kv: {
      get: (key) => structuredClone(map.get(key)),
      put: (key, value) => map.set(key, structuredClone(value)),
      delete: (key) => map.delete(key),
      list: ({ prefix }) => [...map].filter(([k]) => k.startsWith(prefix)),
    },
    transactionSync: (fn) => fn(),
  };
  const admin = new AdminDO(
    { storage, blockConcurrencyWhile: (fn) => fn() },
    {},
  );
  const env = { ADMIN: { idFromName: (name) => name, get: () => admin } };
  let cookie = "";
  async function api(path, body, status = 200) {
    const response = await worker.fetch(
      new Request(origin + "/api/" + path, {
        method: body ? "POST" : "GET",
        headers: {
          cookie,
          "Content-Type": "application/json",
          "Accept-Language": "es-MX",
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    assert.equal(response.status, status);
    cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
    return response.json();
  }
  assert.ok(
    (await api("capabilities")).capabilities.includes("billing.catalog"),
  );
  const path = "admin/billing/quote";
  const team = {
    tier: "team",
    bundle_id: "complete",
    seats: 3,
    extra_worker_packs: 1,
  };
  assert.equal((await api(path, team, 401)).locale, "es");
  await api("auth/setup", { username: "owner", password: "test password" });
  const quote = await api(path, team);
  assert.equal(quote.total_cents, 22100);
  assert.equal(quote.included_workers, 11);
  assert.equal(quote.total_included_workers, 13);
  assert.equal(
    (await api(path, { ...team, interval: "annual" })).total_cents,
    212160,
  );
  const enterprise = await api(path, {
    tier: "enterprise",
    seats: 1,
    setup_tier: "standard",
  });
  assert.equal(enterprise.first_year_total_cents, 2520000);
});

test("every rule that TypeScript calls exists in Blasto, and every Blasto rule is called", async () => {
  const read = async (folder, pattern) => {
    const root = new URL(folder, import.meta.url);
    const names = (await readdir(root)).filter((name) => pattern.test(name));
    return (await Promise.all(names.map((name) => readFile(new URL(name, root), "utf8")))).join("\n");
  };
  const source = await read("../src/", /\.ts$/) + await read("../src/adapters/", /\.ts$/);
  const program = await read("../blasto/", /\.blasto$/);
  const called = new Set([...source.matchAll(
    /\b(?:call|command|flag|read|recall|rule|invoke)(?:<[^(]*>)?\(\s*"([a-z]+\.\w+)"/g)].map((m) => m[1]));
  const defined = new Set([...program.matchAll(/op === "([a-z]+\.\w+)"/g)].map((m) => m[1]));
  assert.ok(called.size > 80);
  assert.deepEqual([...called].filter((op) => !defined.has(op)), []);
  assert.deepEqual([...defined].filter((op) => !called.has(op)), []);
  // An unknown command must fail instead of looking like an empty answer.
  assert.throws(() => call("auth.unknown", ""), /Missing output/);
  assert.throws(() => call("unknown.command", ""), /Missing output/);
});

test("the bridge passes awkward facts safely and turns refusals into API errors", () => {
  assert.equal(call("mail.sender", "a\ud800\"\\ud800\n\0é😀"), "a\ufffd\"\\ud800\n\0é😀");
  assert.equal(call("limit.attempt", NaN, NaN, Infinity), "1");
  assert.equal(call("limit.attempt", Infinity, 9.9, 1), "10");
  assert.throws(() => call("mail.sender", undefined), /Missing fact/);
  assert.throws(() => rule("auth.gate", "GET /api/admin/audit", true, false, false),
    (error) => error instanceof Failure && error.status === 401 && error.message === "Sign in required");
  assert.doesNotThrow(() => rule("auth.gate", "GET /api/admin/audit", true, true, false));
  // A command that gives no verdict must not count as permission.
  assert.throws(() => rule("limit.window", 0, "wait", "ip"), /Missing verdict/);
});

test("license batches keep their order beyond one Blasto call", () => {
  const now = Date.now();
  const rows = Array.from({ length: 1201 }, (_, i) => [
    { plan: "trial", status: "active", expires_at: new Date(now + (i % 3 - 1) * 86400000).toISOString() },
    i % 7 ? "active" : "",
  ]);
  const states = licenseStates(rows, now);
  assert.equal(states.length, rows.length);
  assert.ok(states.every((state, i) => state.valid === (i % 7 > 0 && i % 3 === 2)));
  const open = availability(rows.map((_, i) => ({
    active: i % 2 === 0, expires_at: null, max_redemptions: i % 5 ? null : 1, redemptions_count: 1,
  })));
  assert.ok(open.length === rows.length && open.every((value, i) => value === (i % 2 === 0 && i % 5 > 0)));
});

test("a question mark is an ordinary command result", () => {
  assert.equal(call("mail.sender", "?"), "?");
  assert.equal(call("billing.name", "?"), "?");
  assert.equal(call("auth.cookie", "blasto_locale=?", "blasto_locale"), "?");
  assert.equal(negotiatedLanguage(new Request("https://admin.blasto.dev", {
    headers: { cookie: "blasto_locale=?", "accept-language": "es" },
  })), "es");
  const billing = initialBilling();
  billing.bundles[0].name = "?";
  assert.equal(catalog(billing).bundles[0].name, "?");
});

test("large catalogs accept bundle and deal changes", () => {
  const long = (prefix, i) => (prefix + i + "-").padEnd(64, "x");
  for (const size of [101, 1022, 1500]) {
    const billing = initialBilling();
    billing.products = Array.from({ length: size }, (_, i) => ({
      id: long("p", i), name: "Product " + i, description: "",
      monthly_cents: 1000 + i, team_monthly_cents: null, annual_discount_pct: null,
    }));
    const ids = billing.products.map((p) => p.id);
    const bundled = structuredClone(billing);
    change(bundled, "bundles", undefined, "POST", { id: "pair", name: "Pair", products: ids.slice(0, 2), bundle_discount_pct: 10 });
    assert.equal(bundled.bundles.at(-1).products.length, 2);
    const dealt = structuredClone(billing);
    change(dealt, "deals", undefined, "POST", { code: "SAVE", type: "percent_off", value: 10, applicable_skus: ids.slice(0, 1) });
    assert.deepEqual(dealt.deals.at(-1).applicable_skus, ids.slice(0, 1));
    // An unknown product is still refused as an invalid choice.
    assert.throws(() => change(structuredClone(billing), "bundles", undefined, "POST",
      { id: "pair", name: "Pair", products: ["nope", ids[0]], bundle_discount_pct: 10 }),
      (error) => error.status === 400 && error.message.startsWith("Expected "));
    assert.throws(() => change(structuredClone(billing), "deals", undefined, "POST",
      { code: "SAVE", type: "percent_off", value: 10, applicable_skus: ["nope"] }),
      (error) => error.status === 400 && error.message.startsWith("Expected "));
    // A value that joins two product IDs with the option separator is not a product.
    assert.throws(() => change(structuredClone(billing), "bundles", undefined, "POST",
      { id: "pair", name: "Pair", products: [ids[0] + "\n" + ids[1], ids[2] + "\n" + ids[3]], bundle_discount_pct: 10 }),
      (error) => error.status === 400 && error.message.startsWith("Expected "));
    assert.equal(catalog(bundled).products.length, size);
  }
});

test("large catalogs stay within the limits of a Blasto call", () => {
  const long = (prefix, i) => (prefix + i + "-").padEnd(64, "x");
  for (const [size, groups] of [[3, 0], [100, 10], [500, 50], [1000, 11], [1016, 3], [1025, 0], [2500, 40]]) {
    const billing = initialBilling();
    billing.products = Array.from({ length: size }, (_, i) => ({
      id: long("p", i), name: "Product " + i, description: "",
      monthly_cents: 1000 + i, team_monthly_cents: i % 2 ? 500 + i : null, annual_discount_pct: i % 3 ? null : 10,
    }));
    const products = billing.products.map((p) => p.id);
    billing.bundles = Array.from({ length: groups }, (_, i) => ({
      id: long("b", i), name: "Bundle " + i, products: i % 2 ? products : products.slice(i),
      monthly_cents: i === 1 ? 5000 : null, team_monthly_cents: i === 1 ? 4000 : null, bundle_discount_pct: 10,
    }));
    const result = catalog(billing);
    const off = (n, pct) => Math.round(n * (100 - pct) / 100);
    const total = (rows, key) => rows.reduce((n, row) => n + row[key], 0);
    assert.equal(result.products.length, size);
    billing.products.forEach((p, i) => {
      const pct = p.annual_discount_pct ?? 20;
      assert.equal(result.products[i].annual_cents, off(p.monthly_cents * 12, pct));
      assert.equal(result.tiers.team.products[i].annual_cents, off((p.team_monthly_cents ?? p.monthly_cents) * 12, pct));
    });
    billing.bundles.forEach((b, i) => {
      for (const [rows, priced, fixed] of [
        [result.products, result.bundles[i], b.monthly_cents],
        [result.tiers.team.products, result.tiers.team.bundles[i], b.team_monthly_cents],
      ]) {
        const members = rows.filter((p) => b.products.includes(p.id));
        assert.equal(priced.monthly_cents, fixed ?? off(total(members, "monthly_cents"), 10));
        assert.equal(priced.annual_cents, fixed === null ? off(total(members, "annual_cents"), 10) : off(fixed * 12, 20));
      }
      assert.deepEqual(result.bundles[i].products, b.products);
    });
  }
});
