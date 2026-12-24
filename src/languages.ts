import { invoke } from "./blasto-runtime.ts";
export const SUPPORTED_LANGUAGES = ["en", "es"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE = "en";

// Bound WASI invocations even for long lists of repeated language tags.
const primaries = new Map<string, Language | null>();
export function normalizeLanguage(tag: unknown): Language | null {
  if (typeof tag !== "string") return null;
  const subtag = tag.trim().split("-", 1)[0];
  if (!/^[a-z]{2}$/i.test(subtag)) return null;
  if (primaries.has(subtag)) return primaries.get(subtag) ?? null;
  const primary = invoke("locale", subtag);
  const result = SUPPORTED_LANGUAGES.find((lang) => lang === primary) ?? null;
  primaries.set(subtag, result);
  return result;
}

export function languageFromAcceptLanguage(
  header?: string | null,
): Language | null {
  let best: Language | null = null,
    weight = 0;
  for (const item of header?.split(",") ?? []) {
    const [tag, ...params] = item.split(";");
    if (weight === 1) break;
    const lang = normalizeLanguage(tag);
    const param = params.find((p) => /^\s*q\s*=/i.test(p));
    const q = param === undefined ? 1 : Number(param.split("=")[1]);
    if (lang && q > weight && q <= 1) {
      best = lang;
      weight = q;
    }
  }
  return best;
}

export function negotiatedLanguage(request: Request) {
  const cookie = request.headers
    .get("cookie")
    ?.match(/(?:^|;\s*)blasto_locale=([^;]+)/);
  return (
    normalizeLanguage(cookie?.[1]) ??
    languageFromAcceptLanguage(request.headers.get("accept-language"))
  );
}
