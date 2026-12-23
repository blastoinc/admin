import type { KeyValues } from "./adapters/storage.ts";
export interface Config {
  OBJECTS?: import("./adapters/object-storage.ts").Objects;
  EMAIL?: SendEmail | import("./adapters/email.ts").Mailer;
  LICENSE_ED25519_PRIVATE_KEY?: string;
  LICENSE_ED25519_PUBLIC_KEY?: string;
  LICENSE_RENEW_URL?: string;
  LICENSE_OFFLINE_GRACE_HOURS?: string;
  BLASTO_INVITE_SERVICE_SECRET?: string;
  ALLOWED_ORIGINS?: string;
  EMAIL_FROM?: string;
  WAITLIST_ALERT_EMAIL?: string;
  ADMIN_PUBLIC_URL?: string;
  BLASTO_LOCAL_MODE?: string;
  LICENSE_SIGNING_SECRET?: string;
}
export async function deliver(
  env: Config,
  store: KeyValues,
  to: string,
  subject: string,
  value: string,
) {
  const text =
    subject +
    "\n\n" +
    value +
    "\n\n" +
    (env.ADMIN_PUBLIC_URL || "https://admin.blasto.dev");
  const html =
    '<pre style="white-space:pre-wrap;overflow-wrap:anywhere">' +
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;") +
    "</pre>";
  const message = {
    from: env.EMAIL_FROM || "admin@blasto.dev",
    to,
    subject,
    text,
    html,
  };
  if (env.EMAIL && env.EMAIL_FROM) {
    try {
      await env.EMAIL.send(message);
      return "sent";
    } catch {
      /* Preserve failed delivery for operator review. */
    }
  }
  const id = crypto.randomUUID(),
    created_at = new Date().toISOString();
  const status = env.EMAIL ? "failed" : "outbox";
  store.put("outbox:" + created_at + id, {
    ...message,
    id,
    created_at,
    status,
  });
  return status;
}
