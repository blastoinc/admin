import { call, Failure, flag, rule } from "./rules.ts";

export interface TurnstileConfig {
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_REQUIRED?: string;
  ADMIN_PUBLIC_URL?: string;
}

const siteverify = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const present = (value?: string) => typeof value === "string" && value.trim() !== "";

export function turnstileSiteKey(env: TurnstileConfig = {}) {
  return present(env.TURNSTILE_SITE_KEY) ? env.TURNSTILE_SITE_KEY!.trim() : "";
}

/** True when Turnstile must be verified, including partial configuration. */
export function turnstileEnforced(env: TurnstileConfig = {}) {
  return flag("turnstile.enforced", present(env.TURNSTILE_SITE_KEY),
    present(env.TURNSTILE_SECRET_KEY), env.TURNSTILE_REQUIRED === "true");
}

/** The challenge that a request must solve, or empty text. */
export const turnstileAction = (action: string) => call("turnstile.action", action);

function expectedHostnames(env: TurnstileConfig, hostname: string) {
  const hosts = new Set<string>();
  if (hostname) hosts.add(hostname.toLowerCase());
  if (present(env.ADMIN_PUBLIC_URL)) {
    try {
      hosts.add(new URL(env.ADMIN_PUBLIC_URL!).hostname.toLowerCase());
    } catch {
      /* Ignore a malformed public URL and keep the request host. */
    }
  }
  return hosts;
}

/** Verify a browser Turnstile token. No-ops when Turnstile is unset. */
export async function verifyTurnstile(
  token: unknown,
  env: TurnstileConfig,
  ip: string,
  expectedAction: string,
  hostname = "",
) {
  if (!turnstileEnforced(env)) return;
  const responseToken = typeof token === "string" ? token : "";
  rule("turnstile.token", present(env.TURNSTILE_SITE_KEY), present(env.TURNSTILE_SECRET_KEY),
    typeof token === "string", responseToken.length);
  let result: { success?: unknown; hostname?: unknown; action?: unknown };
  try {
    const response = await fetch(siteverify, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        secret: env.TURNSTILE_SECRET_KEY!.trim(),
        response: responseToken,
        ...(ip && ip !== "unknown" ? { remoteip: ip } : {}),
      }),
    });
    if (!response.ok) throw new Error("siteverify");
    result = await response.json();
  } catch {
    throw new Failure("TURNSTILE_FAILED", 403);
  }
  const text = (value: unknown) => typeof value === "string" ? value : "";
  rule("turnstile.result", result.success === true, text(result.action), expectedAction,
    text(result.hostname), ...expectedHostnames(env, hostname));
}
