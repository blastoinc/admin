import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import { runInNewContext } from "node:vm";
import { blastoUi, pageScript } from "./page.js";
register("../scripts/loader.mjs", import.meta.url);
const { renderHtml } = await import("../src/ui.ts");
const { renderDevice } = await import("../src/device-page.ts");
const { blastoUiScript, blastoUiStyles, themeHeadSnippet } = await import("../src/blasto-ui.ts");
const { uiStrings } = await import("../src/page-shell.ts");
const { catalogs } = await import("../src/i18n.ts");

const pages = ["en", "es"].flatMap((lang) => [renderHtml(lang, true), renderHtml(lang, false), renderDevice(lang, "ABCD-EFGH")]);

test("every page starts with the theme snippet and carries the shared components", () => {
  for (const html of pages) {
    assert.match(html, /<html [^>]*data-module="admin" data-blasto-module="admin"><head><script>/);
    assert.ok(html.split("<head>")[1].startsWith(themeHeadSnippet.trimEnd()));
    assert.ok(html.includes(blastoUiStyles) && html.includes(blastoUiScript));
    assert.match(html, /viewport-fit=cover/);
    for (const [, code] of html.matchAll(/<script(?: data-blasto-ui)?>([\s\S]*?)<\/script>/g)) new Function(code);
  }
});

test("both catalogs translate every string of the shared components", () => {
  const defaults = blastoUiScript.match(/strings = \{([\s\S]*?)\n\s*\};/i)[1];
  const keys = [...defaults.matchAll(/(\w+): "/g)].map((match) => match[1]);
  assert.ok(keys.length > 10);
  for (const lang of ["en", "es"])
    assert.deepEqual(keys.filter((key) => !uiStrings(lang)[key]), []);
});

/** Runs the signed-in dashboard on stub elements. */
async function dashboard(session = {}, profile) {
  const elements = {}, ui = blastoUi(), requests = [];
  let theme = "system";
  ui.initTheme = (options) => {
    ui.onChange = options.onChange ?? ui.onChange;
    theme = options.profilePreference ?? theme;
  };
  ui.getPreference = () => theme;
  const document = { documentElement: {}, querySelector: (key) => elements[key] ??= {} };
  await runInNewContext(pageScript(renderHtml("en", true)), {
    document, navigator: {}, BlastoUI: ui,
    fetch: async (url, init) => {
      requests.push([init.method, url, init.body]);
      return { ok: true, json: async () => url === "/api/profile/theme" ? profile
        : { authenticated: true, tenants: [], licenses: [], ...session } };
    },
  });
  return {
    elements, ui, requests, theme: () => theme,
    click: (act) => document.onclick({ target: { closest: () => ({ dataset: { act } }) } }),
    choose: (value) => { theme = value; return ui.onChange(value); },
  };
}

test("Settings offers the theme control and a local owner keeps the choice in the browser", async () => {
  const page = await dashboard();
  const settings = catalogs.en.settings;
  const tab = page.elements["#header"]?.innerHTML ?? Object.values(page.elements).map((e) => e.innerHTML).join("");
  const act = [...tab.matchAll(/data-act="(tab:\d+)"[^>]*>([^<]*)/g)].find((match) => match[2].trim() === settings);
  assert.ok(act, "Settings is in the navigation");
  await page.click(act[1]);
  assert.match(page.elements["#root"].innerHTML, /data-theme-control|theme-control/);
  await page.choose("dark");
  assert.ok(!page.requests.some(([, url]) => url === "/api/profile/theme"));
  assert.ok(page.ui.calls.some(([, message]) => message === catalogs.en.themeSaved));
});

test("Core sign-in applies the profile theme, saves changes and reports a failed sync", async () => {
  const user = { username: "ada", theme_preference: "dark" };
  const page = await dashboard({ sso_enabled: true, user }, { synced: false });
  assert.equal(page.theme(), "dark");
  await page.choose("light");
  assert.deepEqual(page.requests.at(-1), ["PUT", "/api/profile/theme", '{"theme_preference":"light"}']);
  assert.ok(page.ui.calls.some(([, message]) => message === catalogs.en.themeLocal));
});
