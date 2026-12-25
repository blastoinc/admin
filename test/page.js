import { register } from "node:module";
register("../scripts/loader.mjs", import.meta.url);
const { blastoUiScript } = await import("../src/blasto-ui.ts");

/** The vendored components, loaded without a DOM. Its list helpers are plain functions. */
export const kit = (() => {
  const module = { exports: {} };
  new Function("module", blastoUiScript)(module);
  return module.exports;
})();

/** The page's own code. The theme snippet comes first and uses the same bare script tag. */
export const pageScript = (html) => html.split("<script>").at(-1).split("</script>")[0];

/**
 * Stands in for the vendored components, for tests that run a page without a real DOM.
 * The app lists are the real ones. Every call that draws the switcher is kept in switchers.
 */
export function blastoUi(calls = [], hostname = "admin.blasto.dev") {
  const noop = () => {};
  const switchers = [], sheets = [];
  return {
    calls, switchers, sheets,
    getDefaultApps: (options) => kit.getDefaultApps({ hostname, ...options }),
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
    initNavSheet: (sheet) => sheets.push(sheet), closeNavSheet: noop,
    statusStrip: { create: () => ({}), update: noop },
    initTheme: noop, syncThemeControls: noop, setStrings: noop, getPreference: () => "system",
  };
}
