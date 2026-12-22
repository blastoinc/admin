export const SUPPORTED_LANGUAGES = ["en", "es"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];
export const DEFAULT_LANGUAGE = "en";

export function normalizeLanguage(tag: unknown): Language | null {
  if (typeof tag !== "string") return null;
  const primary = tag.trim().toLowerCase().split("-")[0];
  return SUPPORTED_LANGUAGES.find((lang) => lang === primary) ?? null;
}

export function languageFromAcceptLanguage(
  header?: string | null,
): Language | null {
  let best: Language | null = null,
    weight = 0;
  for (const item of header?.split(",") ?? []) {
    const [tag, ...params] = item.split(";");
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
