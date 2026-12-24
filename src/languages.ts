import { invoke } from "./blasto-runtime.ts";
import { call } from "./rules.ts";
export const SUPPORTED_LANGUAGES = ["en", "es"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE = "en";

const supported = (tag: string) => SUPPORTED_LANGUAGES.find((lang) => lang === tag) ?? null;

// Bound WASI invocations even for long lists of repeated language tags.
const primaries = new Map<string, Language | null>();
export function normalizeLanguage(tag: unknown): Language | null {
  if (typeof tag !== "string") return null;
  const subtag = tag.trim().split("-", 1)[0];
  if (!/^[a-z]{2}$/i.test(subtag)) return null;
  if (primaries.has(subtag)) return primaries.get(subtag) ?? null;
  const result = supported(invoke("locale", subtag));
  primaries.set(subtag, result);
  return result;
}

export function languageFromAcceptLanguage(
  header?: string | null,
): Language | null {
  return header ? supported(call("language.accept", header)) : null;
}

export function negotiatedLanguage(request: Request) {
  const cookies = request.headers.get("cookie");
  return (
    normalizeLanguage(cookies ? call("auth.cookie", cookies, "blasto_locale") : null) ??
    languageFromAcceptLanguage(request.headers.get("accept-language"))
  );
}
