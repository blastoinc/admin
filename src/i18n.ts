import en from "./locales/en.json";
import es from "./locales/es.json";
import type { Language } from "./languages.ts";
import { read } from "./rules.ts";

export const catalogs = { en, es };
export function translate(
  lang: Language,
  key: keyof typeof en,
  values: Record<string, string> = {},
) {
  return catalogs[lang][key].replace(/{{(\w+)}}/g, (_, name) => values[name]);
}

export function errorMessage(lang: Language, error: string, values: Record<string, string> = {}) {
  const { key, first, second } = read<{ key: keyof typeof en; first: string; second: string }>(
    "language.error", error, Object.hasOwn(en, error));
  return translate(lang, key, { min: first, max: second, options: first, ...values });
}
