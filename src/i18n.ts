import en from "./locales/en.json";
import es from "./locales/es.json";
import type { Language } from "./languages.ts";

export const catalogs = { en, es };
export function translate(
  lang: Language,
  key: keyof typeof en,
  values: Record<string, string> = {},
) {
  return catalogs[lang][key].replace(/{{(\w+)}}/g, (_, name) => values[name]);
}

export function errorMessage(lang: Language, error: string) {
  if (error === "Use 12\u2013256 password characters")
    return translate(lang, "passwordLengthError");
  if (Object.hasOwn(en, error))
    return translate(lang, error as keyof typeof en);
  const range = error.match(/^Expected integer between (\d+) and (\d+)$/);
  if (range)
    return translate(lang, "Expected integer between {{min}} and {{max}}", {
      min: range[1],
      max: range[2],
    });
  if (error.startsWith("Expected "))
    return translate(lang, "Expected {{options}}", { options: error.slice(9) });
  return translate(lang, "requestFailed");
}
