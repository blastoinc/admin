import { SUPPORTED_LANGUAGES, type Language } from "./languages.ts";
import { call, recall } from "./rules.ts";

export const INTL_LOCALES = Object.fromEntries(
  SUPPORTED_LANGUAGES.map((lang) => [lang, call("language.intl", lang)]),
) as Record<Language, string>;
export const localeFor = (lang: Language) => INTL_LOCALES[lang];
export const atTimeWord = (lang: Language) => recall("language.timeWord", lang);
