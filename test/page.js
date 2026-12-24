/** The page's own code. The theme snippet comes first and uses the same bare script tag. */
export const pageScript = (html) => html.split("<script>").at(-1).split("</script>")[0];

/** Stands in for the vendored components, for tests that run a page without a real DOM. */
export function blastoUi(calls = []) {
  const noop = () => {};
  return {
    calls,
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
    initNavSheet: noop, closeNavSheet: noop,
    statusStrip: { create: () => ({}), update: noop },
    initTheme: noop, syncThemeControls: noop, setStrings: noop, getPreference: () => "system",
  };
}
