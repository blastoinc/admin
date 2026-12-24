import type { Config } from "./email.ts";
import type { CoreConfig } from "./trust.ts";
import type { SsoConfig } from "./core-sso.ts";
import { describe, type License, type Product, type Tenant } from "./licensing.ts";

export const apps = [
  ["command-center", "Command Center", "blasto-command-center://"],
  ["core", "Blasto Core", null],
  ["vibe", "Blasto Vibe", "blasto-vibe://"],
  ["pulse", "Blasto Pulse", "blasto-pulse://"],
  ["bots", "Blasto Bots", "blasto-bots://"],
  ["admin", "Blasto Admin", null],
] as const;

export type SwitcherApp = {
  id: typeof apps[number][0];
  name: typeof apps[number][1];
  icon_key: typeof apps[number][0];
  web_url: string;
  uri_scheme: typeof apps[number][2];
  sso_handoff: boolean;
};

type SwitcherEnv = {
  COMMAND_CENTER_URL?: string;
  CORE_URL?: string;
  BLASTO_CORE_URL?: string;
  VIBE_URL?: string;
  PULSE_URL?: string;
  BOTS_URL?: string;
  ADMIN_PUBLIC_URL?: string;
  BLASTO_LOCAL_MODE?: string;
  CORE_SSO_URL?: string;
};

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

/** Sibling origins on the shared Blasto environment, used when explicit URLs are unset. */
export function siblingOrigin(id: string, hostname: string) {
  const host = hostname.replace(/\.$/, "").toLowerCase();
  const env = host === "dev.blasto.dev" || host.endsWith(".dev.blasto.dev")
    ? "dev.blasto.dev"
    : host === "blasto.dev" || (host.endsWith(".blasto.dev") && !host.endsWith(".dev.blasto.dev"))
      ? "blasto.dev"
      : "";
  if (!env) return;
  const label = id === "command-center" ? "command" : id;
  return "https://" + label + "." + env;
}

function configuredOrigins(env: SwitcherEnv, url: URL) {
  return {
    "command-center": env.COMMAND_CENTER_URL,
    core: env.CORE_URL || env.BLASTO_CORE_URL,
    vibe: env.VIBE_URL,
    pulse: env.PULSE_URL,
    bots: env.BOTS_URL,
    admin: env.ADMIN_PUBLIC_URL || url.origin,
  };
}

/** All six apps in canonical order, with configured URLs first and sibling origins next. */
export function switcherApps(env: SwitcherEnv, url: URL): SwitcherApp[] {
  const defaults = configuredOrigins(env, url);
  const local = env.BLASTO_LOCAL_MODE === "true";
  const sso_handoff = !!env.CORE_SSO_URL;
  return apps.map(([id, name, uri_scheme]) => ({
    id, name, icon_key: id, uri_scheme, sso_handoff,
    web_url: switcherOrigin(defaults[id], local) ?? siblingOrigin(id, url.hostname) ??
      (id === "admin" ? switcherOrigin(url.origin, local) ?? "" : ""),
  }));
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

  const defaults = configuredOrigins(env, url);
  const local = env.BLASTO_LOCAL_MODE === "true";
  const sso_handoff = !!env.CORE_SSO_URL;
  const entitled_apps = [];
  for (const [id, name, uri_scheme] of apps) {
    if (id !== "admin" && !products.has(id)) continue;
    const instance = id === "admin" ? undefined : tenant?.instance_urls[id];
    const web_url = switcherOrigin(instance, local) ?? switcherOrigin(defaults[id], local);
    if (web_url) entitled_apps.push({ id, name, icon_key: id, web_url, uri_scheme, sso_handoff });
  }
  const resolved = switcherApps(env, url).map((app) => {
    const instance = app.id === "admin" ? undefined : tenant?.instance_urls[app.id];
    return { ...app, web_url: switcherOrigin(instance, local) ?? app.web_url };
  });
  const revision = revisionOf([
    scope.map(t => [t.id, t.updated_at, t.status, t.instance_urls]),
    selected, defaults, local, entitled_apps, resolved,
  ]);
  return { api_version: "1", switcher: { current_app: "admin", revision, entitled_apps, apps: resolved } };
}
