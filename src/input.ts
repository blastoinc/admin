import { invoke } from "./blasto-runtime.ts";
export type Body = Record<string, unknown>;
export class Failure extends Error {
  constructor(
    message: string,
    public status = 400,
    public retryAfter?: number,
  ) {
    super(message);
  }
}
export function check(
  value: unknown,
  message = "Invalid input",
  status = 400,
): asserts value {
  if (!value) throw new Failure(message, status);
}
export function object(v: unknown): Body {
  check(v && typeof v === "object" && !Array.isArray(v));
  return v as Body;
}
export function str(v: unknown, min = 0, max = 2000) {
  check(
    typeof v === "string" && v.trim().length >= min && v.length <= max,
    "Invalid text or missing required field",
  );
  return v.trim();
}
export function num(v: unknown, min = 0, max = 10000000) {
  check(
    typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max,
    "Expected integer between " + min + " and " + max,
  );
  return v;
}
export function bool(v: unknown) {
  check(typeof v === "boolean", "Expected boolean");
  return v;
}
export function choice<T extends string>(v: unknown, options: readonly T[]): T {
  check(options.includes(v as T), "Expected " + options.join(", "));
  return v as T;
}
export function list(v: unknown) {
  check(
    Array.isArray(v) && v.length <= 100 && new Set(v).size === v.length,
    "Expected unique list",
  );
  return v;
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
