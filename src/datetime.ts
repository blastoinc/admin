import type { Language } from "./languages.ts";
import { localeFor } from "./locale-format.ts";
import { translate } from "./i18n.ts";

type Value = Date | number | string;
type Options = Intl.DateTimeFormatOptions;

export const timestampOptions = {
  dateStyle: "medium",
  timeStyle: "medium",
} as const;

export const bucketOptions = {
  daily: { dateStyle: "medium", timeZone: "UTC" },
  monthly: { month: "long", year: "numeric", timeZone: "UTC" },
} as const;

function format(value: Value, lang: Language, options: Options) {
  const day = typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value);
  const clock = typeof value === "string" && /^\d\d:\d\d$/.test(value);
  const date = new Date(
    day ? value + "T12:00:00Z" : clock ? "2000-01-01T" + value + ":00Z" : value,
  );
  if (!Number.isFinite(date.getTime())) return translate(lang, "unknown");
  return new Intl.DateTimeFormat(
    localeFor(lang),
    day || clock ? { ...options, timeZone: "UTC" } : options,
  ).format(date);
}

export function formatDate(
  value: Value,
  lang: Language,
  dateStyle: Options["dateStyle"] = "medium",
) {
  return format(value, lang, { dateStyle });
}

export function formatTime(
  value: Value,
  lang: Language,
  timeFormat?: "12h" | "24h",
) {
  return format(value, lang, {
    timeStyle: "short",
    hour12: timeFormat === undefined ? undefined : timeFormat === "12h",
  });
}

export function formatDateTime(
  value: Value,
  lang: Language,
  options: Options = timestampOptions,
) {
  return format(value, lang, options);
}

export function formatRelativeTime(value: Value, lang: Language) {
  const seconds = (new Date(value).getTime() - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return translate(lang, "unknown");
  const formatter = new Intl.RelativeTimeFormat(localeFor(lang), {
    numeric: "auto",
  });
  for (const [unit, size] of [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ] as const) {
    if (Math.abs(seconds) >= size)
      return formatter.format(Math.round(seconds / size), unit);
  }
  return formatter.format(Math.round(seconds), "second");
}
