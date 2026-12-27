import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript, withStyles } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { renderHtml } = await import("../src/ui.ts");
const { catalogs: { en, es } } = await import("../src/i18n.ts");

function node() {
  return {
    innerHTML: "",
    textContent: "",
    hidden: false,
    disabled: false,
    open: false,
    focused: false,
    scrolled: false,
    focus() { this.focused = true; },
    scrollIntoView() { this.scrolled = true; },
    querySelector(selector) {
      if (selector === ".auth-error-text") return this.textNode ??= node();
      if (selector === ".primary") return this.button ??= node();
      if (selector === "output") return this.output ??= node();
      return node();
    },
    insertBefore() {},
  };
}

async function open({ lang = "en", session, login } = {}) {
  const html = renderHtml(lang, true);
  const elements = {};
  const document = {
    documentElement: {},
    querySelector: (selector) => (elements[selector] ??= node()),
  };
  const catalog = lang === "es" ? es : en;
  await runInNewContext(pageScript(html), {
    BlastoUI: blastoUi(),
    document,
    navigator: {},
    FormData: class {
      constructor() {}
      *[Symbol.iterator]() {}
    },
    location: { assign() {} },
    fetch: async (url) => {
      if (url === "/api/auth/session?view=dashboard")
        return { ok: true, json: async () => session ?? { authenticated: false, setup_required: false, totp_enabled: true } };
      if (typeof login === "function") return login(url);
      return login ?? {
        ok: false,
        json: async () => ({ message: catalog["Invalid credentials"] }),
      };
    },
  });
  return { html, elements, document, catalog };
}

function banner(elements) {
  return elements["#login-error"];
}

function assertBannerChrome(html) {
  assert.match(html, /\.auth-error \{[^}]*background: #b91c1c/);
  assert.match(html, /\.auth-error \{[^}]*font-size: 18px/);
  assert.match(html, /\.auth-error \{[^}]*font-weight: 700/);
}

test("login, setup and SSO cards include a hidden assertive error banner", async () => {
  for (const [lang, catalog] of [["en", en], ["es", es]]) {
    const login = await open({ lang, session: { authenticated: false, setup_required: false, totp_enabled: true } });
    assertBannerChrome(withStyles(login.html));
    assert.match(login.elements["#root"].innerHTML, /id="login-error"[^>]*role="alert"[^>]*aria-live="assertive"/);
    assert.ok(login.elements["#root"].innerHTML.includes(catalog.loginFailed));
    assert.ok(login.elements["#root"].innerHTML.includes(catalog.otp));

    const setup = await open({ lang, session: { authenticated: false, setup_required: true } });
    assert.match(setup.elements["#root"].innerHTML, /id="login-error"[^>]*role="alert"/);
    assert.ok(setup.elements["#root"].innerHTML.includes(catalog.setup));

    const sso = await open({
      lang,
      session: { authenticated: false, sso_enabled: true, sso_login_url: "/api/auth/sso/login" },
    });
    assert.match(sso.elements["#root"].innerHTML, /id="login-error"[^>]*role="alert"/);
    assert.ok(sso.elements["#root"].innerHTML.includes(catalog.ssoLogin));
  }
});

test("the sign-in card follows the shared layout, and the top bar holds the name and the language", async () => {
  for (const [lang, catalog] of [["en", en], ["es", es]])
    for (const [session, title, button] of [
      [{ authenticated: false, sso_enabled: true, sso_login_url: "/api/auth/sso/login" }, catalog.login, catalog.ssoLogin],
      [{ authenticated: false, setup_required: false }, catalog.login, catalog.login],
      [{ authenticated: false, setup_required: true }, catalog.setup, catalog.createOwner],
    ]) {
      const { elements } = await open({ lang, session });
      const [bar, page] = elements["#root"].innerHTML.split("</header>");
      assert.match(bar, /class="blasto-topbar-name">Blasto Admin</);
      assert.match(bar, /class="blasto-topbar-actions"><select id="language"/);
      const card = page.split('<main class="blasto-signin"><section class="blasto-signin-card">')[1].split("</section></main>")[0];
      assert.ok(card.startsWith("<h1>" + title + "</h1><p>"), title);
      assert.doesNotMatch(card, /id="language"|<img|class="brand"/);
      const order = ["<h1>", "<p>", 'id="login-error"', ">" + button + "</button>"].map((part) => card.indexOf(part));
      assert.ok(order[0] === 0 && order.every((place, i) => !i || place > order[i - 1]), order.join());
    }
});

test("an authenticated session loads the app and never draws the Core sign-in card", async () => {
  const html = renderHtml("en", true);
  const elements = {};
  const document = {
    documentElement: {},
    querySelector: (selector) => (elements[selector] ??= node()),
  };
  await runInNewContext(pageScript(html), {
    BlastoUI: blastoUi(),
    document,
    navigator: {},
    location: { assign() { throw new Error("signed-in session must not redirect"); } },
    fetch: async (url) => ({
      ok: true,
      json: async () => url === "/api/auth/session?view=dashboard"
        ? { authenticated: true, sso_enabled: true, sso_auto: false, user: { username: "ada" } }
        : { tenants: [], licenses: [], overview: {} },
    }),
  });
  assert.ok(!elements["#root"].innerHTML.includes(en.ssoLogin));
  assert.match(elements["#root"].innerHTML, /id="page-title"|tenants|workspace/i);
});

test("a silent Core check starts without drawing the sign-in card", async () => {
  const visited = [];
  const html = renderHtml("en", true);
  const elements = {};
  const document = {
    documentElement: {},
    querySelector: (selector) => (elements[selector] ??= node()),
  };
  await runInNewContext(pageScript(html), {
    BlastoUI: blastoUi(),
    document,
    navigator: {},
    location: { assign: (url) => visited.push(url) },
    fetch: async () => ({
      ok: true,
      json: async () => ({
        authenticated: false, sso_enabled: true, sso_auto: true, sso_login_url: "/api/auth/sso/login",
      }),
    }),
  });
  assert.deepEqual(visited, ["/api/auth/sso/login?auto=1"]);
  assert.equal(elements["#root"]?.innerHTML ?? "", "");
});

test("after a held silent check the Core sign-in card is shown", async () => {
  const { elements, catalog } = await open({
    session: {
      authenticated: false, sso_enabled: true, sso_auto: false, sso_login_url: "/api/auth/sso/login",
    },
  });
  assert.ok(elements["#root"].innerHTML.includes(catalog.ssoLogin));
});

test("failed login shows the prominent red banner instead of a toast", async () => {
  const { elements, catalog } = await open();
  await elements.form.onsubmit({ preventDefault() {} });
  const alert = banner(elements);
  assert.equal(alert.hidden, false);
  assert.equal(alert.querySelector(".auth-error-text").textContent, catalog["Invalid credentials"]);
  assert.equal(alert.focused, true);
  assert.equal(alert.scrolled, true);
  assert.equal(elements["#toast"]?.textContent ?? "", "");
});

test("failed login covers TOTP, Turnstile and network errors with the same banner", async () => {
  const cases = [
    { message: en["Invalid credentials"] },
    { message: en.TURNSTILE_FAILED },
    { message: en.TURNSTILE_REQUIRED },
    { message: en["Retry next minute"] },
  ];
  for (const body of cases) {
    const { elements } = await open({
      login: { ok: false, json: async () => body },
    });
    await elements.form.onsubmit({ preventDefault() {} });
    assert.equal(banner(elements).hidden, false);
    assert.equal(banner(elements).querySelector(".auth-error-text").textContent, body.message);
  }

  const network = await open({
    login: async () => { throw new TypeError("offline"); },
  });
  await network.elements.form.onsubmit({ preventDefault() {} });
  assert.equal(banner(network.elements).querySelector(".auth-error-text").textContent, en.requestFailed);

  const spanish = await open({ lang: "es" });
  await spanish.elements.form.onsubmit({ preventDefault() {} });
  assert.equal(
    banner(spanish.elements).querySelector(".auth-error-text").textContent,
    es["Invalid credentials"],
  );
});

test("a session load failure still renders the login card banner", async () => {
  const html = renderHtml("en", true);
  const elements = {};
  const document = {
    documentElement: {},
    querySelector: (selector) => (elements[selector] ??= node()),
  };
  await runInNewContext(pageScript(html), {
    BlastoUI: blastoUi(),
    document,
    navigator: {},
    fetch: async () => { throw new TypeError("offline"); },
  });
  assert.match(elements["#root"].innerHTML, /id="login-error"/);
  assert.equal(banner(elements).hidden, false);
  assert.equal(banner(elements).querySelector(".auth-error-text").textContent, en.requestFailed);
});
