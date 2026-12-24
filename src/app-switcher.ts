import type { Config } from "./email.ts";
import type { CoreConfig } from "./trust.ts";
import type { SsoConfig } from "./core-sso.ts";
import { describe, type License, type Product, type Tenant } from "./licensing.ts";

const apps = [
  ["command-center", "Command Center", "blasto-command-center://"],
  ["core", "Blasto Core", null],
  ["vibe", "Blasto Vibe", "blasto-vibe://"],
  ["pulse", "Blasto Pulse", "blasto-pulse://"],
  ["bots", "Blasto Bots", "blasto-bots://"],
  ["admin", "Blasto Admin", null],
] as const;

export function switcherOrigin(value: string | undefined, local: boolean) {
  if (!value || !/^https?:\/\/[^/\\\s]/i.test(value)) return;
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, "");
    if (url.username || url.password || !host ||
        /(^|\.)(example|placeholder|invalid)(\.|$)/i.test(host) ||
        (!host.startsWith("[") && !host.split(".").every(label =>
          /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)))) return;
    if (url.protocol === "https:" ||
        (local && ["localhost", "127.0.0.1"].includes(url.hostname))) return url.origin;
  } catch {
    // An invalid optional origin cannot prevent other apps from loading.
  }
}

// A change detector over non-secret state, independent of the request time.
function revisionOf(state: unknown) {
  const text = JSON.stringify(state);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return hash >>> 0;
}

/** Called only after operator authorization. Licenses are newest first, as in verification. */
export function appSwitcher(
  tenants: Tenant[], licenses: License[], env: Config & CoreConfig & SsoConfig,
  url: URL, now: number,
) {
  const id = url.searchParams.get("tenant_id");
  const scope = id === null ? tenants : tenants.filter(t => t.id === id);
  const tenant = scope.length === 1 ? scope[0] : undefined;
  const eligible = new Set(scope.filter(t =>
    ["active", "trial", "comped"].includes(t.status)).map(t => t.id));
  const products = new Set<Product>();
  const selected = [];
  for (const l of licenses) {
    if (!eligible.has(l.tenant_id)) continue;
    const valid = describe(l, l.status, now).valid;
    // Never fall through a payment suspension to an earlier grant.
    if (!valid && l.status !== "suspended_unpaid" && l.status !== "suspended") continue;
    eligible.delete(l.tenant_id);
    selected.push([l.id, l.issued_at, l.expires_at, l.status, l.entitlements]);
    if (valid) for (const product of l.entitlements.products) products.add(product);
  }

  const defaults = {
    "command-center": env.COMMAND_CENTER_URL,
    core: env.CORE_URL || env.BLASTO_CORE_URL,
    vibe: env.VIBE_URL,
    pulse: env.PULSE_URL,
    bots: env.BOTS_URL,
    admin: env.ADMIN_PUBLIC_URL || url.origin,
  };
  const local = env.BLASTO_LOCAL_MODE === "true";
  const sso_handoff = !!env.CORE_SSO_URL;
  const entitled_apps = [];
  for (const [id, name, uri_scheme] of apps) {
    if (id !== "admin" && !products.has(id)) continue;
    const instance = id === "admin" ? undefined : tenant?.instance_urls[id];
    const web_url = switcherOrigin(instance, local) ?? switcherOrigin(defaults[id], local);
    if (web_url) entitled_apps.push({ id, name, icon_key: id, web_url, uri_scheme, sso_handoff });
  }
  const revision = revisionOf([
    scope.map(t => [t.id, t.updated_at, t.status, t.instance_urls]),
    selected, defaults, local, entitled_apps,
  ]);
  return { api_version: "1", switcher: { current_app: "admin", revision, entitled_apps } };
}
