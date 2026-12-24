import type { Language } from "./languages.ts";
import { localeFor } from "./locale-format.ts";
import { call } from "./rules.ts";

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
  // A plain date or clock has no time zone, so it is shown in UTC.
  const instant = typeof value === "string" ? call("language.calendar", value) : "";
  const date = new Date(instant || value);
  if (!Number.isFinite(date.getTime())) return "-";
  return new Intl.DateTimeFormat(
    localeFor(lang),
    instant ? { ...options, timeZone: "UTC" } : options,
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
  const distance = new Date(value).getTime() - Date.now();
  if (!Number.isFinite(distance)) return "-";
  const [count, unit] = call("language.relative", distance).split(" ");
  return new Intl.RelativeTimeFormat(localeFor(lang), { numeric: "auto" })
    .format(Number(count), unit as Intl.RelativeTimeFormatUnit);
}
