import { check, Failure } from "./input.ts";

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
  return env.TURNSTILE_REQUIRED === "true" ||
    present(env.TURNSTILE_SITE_KEY) || present(env.TURNSTILE_SECRET_KEY);
}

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
  const site = present(env.TURNSTILE_SITE_KEY);
  const secret = present(env.TURNSTILE_SECRET_KEY);
  if (!site && !secret && env.TURNSTILE_REQUIRED !== "true") return;
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim();
  check(site && secretKey, "TURNSTILE_MISCONFIGURED", 403);
  check(typeof token === "string" && token.length > 0 && token.length <= 2048, "TURNSTILE_REQUIRED", 400);
  const responseToken = token as string;
  let result: { success?: unknown; hostname?: unknown; action?: unknown };
  try {
    const response = await fetch(siteverify, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        secret: secretKey,
        response: responseToken,
        ...(ip && ip !== "unknown" ? { remoteip: ip } : {}),
      }),
    });
    if (!response.ok) throw new Error("siteverify");
    result = await response.json();
  } catch {
    throw new Failure("TURNSTILE_FAILED", 403);
  }
  const hosts = expectedHostnames(env, hostname);
  check(
    result.success === true &&
      result.action === expectedAction &&
      typeof result.hostname === "string" &&
      hosts.has(result.hostname.toLowerCase()),
    "TURNSTILE_FAILED",
    403,
  );
}
