import type { Language } from "./languages.ts";

export const INTL_LOCALES = { en: "en-US", es: "es-ES" } as const;
export const localeFor = (lang: Language) => INTL_LOCALES[lang];
export const atTimeWord = (lang: Language) => (lang === "es" ? "a las" : "at");
