import { invoke } from "./blasto-runtime.ts";
import { check, rule } from "./rules.ts";
export { check, Failure } from "./rules.ts";
export type Body = Record<string, unknown>;

// Report the type and size of a value to Blasto, which decides whether it is valid.
export function object(v: unknown): Body {
  check(v && typeof v === "object" && !Array.isArray(v));
  return v as Body;
}
export function str(v: unknown, min = 0, max = 2000) {
  const text = typeof v === "string" ? v : "";
  rule("field.text", typeof v === "string", text.trim().length, text.length, min, max);
  return text.trim();
}
export function num(v: unknown, min = 0, max = 10000000) {
  const whole = Number.isSafeInteger(v);
  rule("field.integer", whole, whole ? v as number : 0, min, max);
  return v as number;
}
export function bool(v: unknown) {
  rule("field.boolean", typeof v === "boolean");
  return v as boolean;
}
export function choice<T extends string>(v: unknown, options: readonly T[]): T {
  const text = typeof v === "string" ? v : "";
  // Options travel as one line-separated text, so long dynamic lists (every product or bundle
  // ID) stay within the 1,024 list items a Blasto call accepts.
  if (options.length > 100)
    rule("field.choiceText", typeof v === "string", text, options.join("\n"));
  else rule("field.choice", typeof v === "string", text, ...options);
  return v as T;
}
export function list(v: unknown) {
  const rows: unknown[] = Array.isArray(v) ? v : [];
  rule("field.list", Array.isArray(v), rows.length, new Set(rows).size);
  return rows;
}
export function password(v: unknown) {
  rule("field.password", typeof v === "string", typeof v === "string" ? v.length : 0);
  return v as string;
}
export function date(v: unknown) {
  if (v == null || v === "") return null;
  const d = Date.parse(str(v));
  check(Number.isFinite(d), "Invalid date");
  return new Date(d).toISOString();
}
export function email(v: unknown) {
  const raw = str(v, 3, 254);
  check(!/[\s\0]/.test(raw), "Invalid email");
  const address = invoke("email", raw);
  check(address, "Invalid email");
  return address;
}
/** The Content-Length of a request. A malformed one counts as too large. */
export function declaredSize(request: Request) {
  const size = Number(request.headers.get("content-length") || 0);
  return Number.isNaN(size) ? Infinity : size;
}
