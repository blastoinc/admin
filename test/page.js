import { register } from "node:module";
import { runInNewContext } from "node:vm";
register("../scripts/loader.mjs", import.meta.url);
const { blastoUiScript } = await import("../src/blasto-ui.ts");
const { assetBody } = await import("../src/assets.ts");

/** The vendored components, loaded without a DOM. Its list helpers are plain functions. */
export const kit = (() => {
  const module = { exports: {} };
  new Function("module", blastoUiScript)(module);
  return module.exports;
})();

/** The names of the static files that a page loads, in order. */
export const pageAssets = (html) => [...html.matchAll(/<(?:script|link)\b[^>]* (?:src|href)="\/assets\/([^"?]+)/g)].map((match) => match[1]);

/**
 * The page's own code: its inline script, then the files that it loads after the shared components.
 * The theme snippet comes first and uses the same bare script tag.
 */
export const pageScript = (html) => [
  html.split("<script>").at(-1).split("</script>")[0],
  ...pageAssets(html).filter((name) => name.endsWith(".js") && name !== "blasto-ui.js").map(assetBody),
].join("\n");

/** The page with the rules of its stylesheets in place. */
export const withStyles = (html) => html.replace(/<link rel="stylesheet" href="\/assets\/([^"?]+)[^>]*>/g,
  (_, name) => "<style>\n" + assetBody(name) + "</style>");

/** Lets a stub document load another static script into the context, as the browser does for a language. */
export function loadsScripts(context, loaded = []) {
  context.document.createElement = () => ({ remove() {} });
  context.document.head = { append(script) {
    const name = script.src.split("/assets/")[1].split("?")[0];
    loaded.push(name);
    runInNewContext(assetBody(name), context);
    script.onload();
  } };
  return context;
}

/**
 * Stands in for the vendored components, for tests that run a page without a real DOM.
 * Sorting is the real one. Every call that draws the switcher is kept in switchers.
 * getDefaultApps is left out on purpose: Blasto resolves the app addresses, so a page that calls it fails.
 */
export function blastoUi(calls = []) {
  const noop = () => {};
  const switchers = [], sheets = [];
  return {
    calls, switchers, sheets,
    sortSwitcherApps: kit.sortSwitcherApps,
    initAppSwitcher(options) {
      switchers.push(options);
      return { destroy: noop, close: noop };
    },
    async runAction(button, task, options = {}) {
      calls.push(["runAction", options.pendingLabel]);
      try {
        const value = await task();
        const message = typeof options.toast === "function" ? options.toast(value) : options.toast;
        if (message) calls.push(["toast", message]);
        await options.onSuccess?.(value);
        return { ok: true, value };
      } catch (error) {
        await options.onError?.(error);
        return { ok: false, error };
      }
    },
    toast: (message, options) => calls.push(["toast", message, options]),
    setFormDirty: noop, hasUnsavedChanges: () => false,
    confirmDialog: async () => true,
    initNavSheet: (sheet) => sheets.push(sheet), closeNavSheet: noop,
    statusStrip: { create: () => ({}), update: noop },
    initTheme: noop, syncThemeControls: noop, setStrings: noop, getPreference: () => "system",
  };
}
