import { call } from "./rules.ts";
export interface Config {
  OBJECTS?: import("./adapters/object-storage.ts").Objects;
  EMAIL?: SendEmail | import("./adapters/email.ts").Mailer;
  LICENSE_ED25519_PRIVATE_KEY?: string;
  LICENSE_ED25519_PUBLIC_KEY?: string;
  LICENSE_RENEW_URL?: string;
  LICENSE_OFFLINE_GRACE_HOURS?: string;
  BLASTO_CLOUD_ENABLED?: string;
  BLASTO_CLOUD_CHECKOUT_ENABLED?: string;
  BLASTO_CLOUD_SERVICE_SECRET?: string;
  BLASTO_CLOUD_OPERATOR_SECRET?: string;
  BLASTO_CLOUD_CLUSTERS?: string;
  BLASTO_ADMIN_API_KEY?: string;
  BLASTO_INVITE_SERVICE_SECRET?: string;
  BLASTO_FREE_SERVICE_SECRET?: string;
  MACHINE_PEPPER?: string;
  ALLOWED_ORIGINS?: string;
  EMAIL_FROM?: string;
  WAITLIST_ALERT_EMAIL?: string;
  ADMIN_PUBLIC_URL?: string;
  COMMAND_CENTER_URL?: string;
  VIBE_URL?: string;
  PULSE_URL?: string;
  BOTS_URL?: string;
  BLASTO_LOCAL_MODE?: string;
  LICENSE_SIGNING_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_REQUIRED?: string;
}
/** Pass `record` when the outbox must not keep `value`, for example a sign-in code. */
export async function deliver(
  env: Config,
  store: { put(key: string, value: unknown): unknown },
  to: string,
  subject: string,
  value: string,
  record = value,
) {
  const compose = (content: string) => {
    const text = call("mail.text", subject, content, env.ADMIN_PUBLIC_URL || "");
    return {
      from: call("mail.sender", env.EMAIL_FROM || ""),
      to,
      subject,
      text,
      html: call("mail.html", text),
    };
  };
  if (env.EMAIL && env.EMAIL_FROM) {
    try {
      await env.EMAIL.send(compose(value));
      return "sent";
    } catch {
      /* Preserve failed delivery for operator review. */
    }
  }
  const id = crypto.randomUUID(),
    created_at = new Date().toISOString();
  const status = env.EMAIL ? "failed" : "outbox";
  await store.put("outbox:" + created_at + id, {
    ...compose(record),
    id,
    created_at,
    status,
  });
  return status;
}
