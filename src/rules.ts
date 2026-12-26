import { invoke } from "./blasto-runtime.ts";

// Bridge to the command tables in blasto/. Pass facts, get decisions. Rules belong in Blasto.
export class Failure extends Error {
  constructor(
    message: string,
    public status = 400,
    public retryAfter?: number,
    public next?: number,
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

type Fact = string | number | boolean;
const limit = Number.MAX_SAFE_INTEGER;
// Commands read whole numbers. An invalid date or number counts as 0.
function fact(value: Fact) {
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  // A missing field in stored or remote data must not turn into the text "undefined".
  if (typeof value !== "number") throw new TypeError("Missing fact");
  return String(Number.isNaN(value) ? 0 : Math.max(-limit, Math.min(limit, Math.trunc(value))));
}
// JSON.stringify escapes an unpaired surrogate, which Blasto text cannot hold.
export const encoded = (value: unknown) => JSON.stringify(value)
  .replace(/(\\\\)|\\ud[89a-f][0-9a-f]{2}/g, (_, pair?: string) => pair ?? "\ufffd");

/** Runs a command and returns its text. */
export const call = (op: string, ...facts: Fact[]) => invoke(op, encoded(facts.map(fact)));
/** Runs a command that answers yes or no. */
export const flag = (op: string, ...facts: Fact[]) => call(op, ...facts) === "true";
/** Runs a command that answers with JSON. */
export const read = <T>(op: string, ...facts: Fact[]): T => JSON.parse(call(op, ...facts));
/** Runs a command that allows or refuses, and throws its refusal. */
export function rule(op: string, ...facts: Fact[]) {
  const { error, status } = read<{ error: string; status: number }>(op, ...facts);
  // Anything but an explicit permission is refused.
  if (typeof error !== "string") throw new TypeError("Missing verdict");
  check(error === "", error, status);
}
const answers = new Map<string, string>();
/** Like call, for loops over records whose facts take few values, such as a status. */
export function recall(op: string, ...facts: Fact[]) {
  const key = encoded([op, ...facts]);
  let answer = answers.get(key);
  if (answer === undefined) {
    answer = call(op, ...facts);
    if (answers.size < 500) answers.set(key, answer);
  }
  return answer;
}
/** Milliseconds of a stored date, or 0 without one. */
export const millis = (date?: string | null) => date ? Date.parse(date) || 0 : 0;
