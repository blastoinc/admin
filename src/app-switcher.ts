import type { Config } from "./email.ts";
import type { CoreConfig } from "./trust.ts";
import type { SsoConfig } from "./core-sso.ts";
import { licenseStates, type License, type Product, type Tenant } from "./licensing.ts";
import { recall } from "./rules.ts";
import { invoke } from "./blasto-runtime.ts";

type CatalogApp = {
  id: string;
  name: string;
  icon_key: string;
  uri_scheme: string;
};

type BlastoSwitcherApp = CatalogApp & {
  web_url: string;
  sso_handoff: boolean;
};

export type SwitcherApp = {
  id: string;
  name: string;
  icon_key: string;
  web_url: string;
  uri_scheme: string | null;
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

const catalog = JSON.parse(invoke("switcherCatalog")) as CatalogApp[];
const webCatalog = JSON.parse(invoke("switcherWebCatalog")) as CatalogApp[];

export const apps = catalog.map((app) =>
  [app.id, app.name, app.uri_scheme || null] as const);

export const webApps = webCatalog.map((app) =>
  [app.id, app.name, app.uri_scheme || null] as const);

function fromBlasto(app: BlastoSwitcherApp): SwitcherApp {
  return { ...app, uri_scheme: app.uri_scheme || null };
}

function resolveInput(env: SwitcherEnv, url: URL) {
  return {
    command_center_url: env.COMMAND_CENTER_URL ?? "",
    core_url: env.CORE_URL || env.BLASTO_CORE_URL || "",
    vibe_url: env.VIBE_URL ?? "",
    pulse_url: env.PULSE_URL ?? "",
    bots_url: env.BOTS_URL ?? "",
    admin_public_url: env.ADMIN_PUBLIC_URL ?? "",
    origin: url.origin,
    hostname: url.hostname,
    local: env.BLASTO_LOCAL_MODE === "true",
    sso_handoff: !!env.CORE_SSO_URL,
  };
}

function entitledInput(
  env: SwitcherEnv, url: URL, products: Iterable<string>,
  instance: Tenant["instance_urls"] | undefined,
) {
  return {
    ...resolveInput(env, url),
    products: [...products],
    instance_command_center: instance?.["command-center"] ?? "",
    instance_core: instance?.core ?? "",
    instance_vibe: instance?.vibe ?? "",
    instance_pulse: instance?.pulse ?? "",
    instance_bots: instance?.bots ?? "",
  };
}

export function switcherOrigin(value: string | undefined, local: boolean) {
  const origin = invoke("switcherOrigin", JSON.stringify({ value: value ?? "", local }));
  return origin || undefined;
}

/** Shared Blasto environment suffix for a hostname. Localhost and other hosts use production. */
export function switcherHostSuffix(hostname: string) {
  return invoke("switcherHostSuffix", hostname);
}

/** Sibling origins on the shared Blasto environment, used when explicit URLs are unset. */
export function siblingOrigin(id: string, hostname: string) {
  const origin = invoke("siblingOrigin", JSON.stringify({ id, hostname }));
  return origin || undefined;
}

/** Sibling map for the five web apps, resolved from the request hostname. */
export function switcherSiblingMap(hostname: string) {
  return Object.fromEntries(webApps.map(([id]) => [id, siblingOrigin(id, hostname) ?? ""]));
}

/** All six apps in canonical order, with configured URLs first and sibling origins next. */
export function switcherApps(env: SwitcherEnv, url: URL): SwitcherApp[] {
  return (JSON.parse(invoke("switcherApps", JSON.stringify(resolveInput(env, url)))) as BlastoSwitcherApp[])
    .map(fromBlasto);
}

export function switcherMenuRows(
  resolved: Array<SwitcherApp & { description?: string }> = [],
) {
  return invoke("switcherMenuRows", JSON.stringify(resolved.map((app) => ({
    id: app.id, name: app.name, web_url: app.web_url, description: app.description ?? "",
  }))));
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
    recall("license.tenantActive", t.status) === "true").map(t => t.id));
  const products = new Set<Product>();
  const selected = [];
  const candidates = licenses.filter((l) => eligible.has(l.tenant_id));
  const states = licenseStates(candidates.map((l) => [l, "active"]), now);
  for (const [i, l] of candidates.entries()) {
    if (!eligible.has(l.tenant_id)) continue;
    const { valid } = states[i];
    // A suspension also ends the search, so it never falls through to an earlier grant.
    if (recall("license.switcher", valid, l.status) === "skip") continue;
    eligible.delete(l.tenant_id);
    selected.push([l.id, l.issued_at, l.expires_at, l.status, l.entitlements]);
    if (valid) for (const product of l.entitlements.products) products.add(product);
  }

  const input = entitledInput(env, url, products, tenant?.instance_urls);
  const entitled_apps = (JSON.parse(invoke("switcherEntitled", JSON.stringify(input))) as BlastoSwitcherApp[])
    .map(fromBlasto);
  const resolved = (JSON.parse(invoke("switcherResolved", JSON.stringify(input))) as BlastoSwitcherApp[])
    .map(fromBlasto);
  const defaults = {
    "command-center": env.COMMAND_CENTER_URL,
    core: env.CORE_URL || env.BLASTO_CORE_URL,
    vibe: env.VIBE_URL,
    pulse: env.PULSE_URL,
    bots: env.BOTS_URL,
    admin: env.ADMIN_PUBLIC_URL || url.origin,
  };
  const revision = revisionOf([
    scope.map(t => [t.id, t.updated_at, t.status, t.instance_urls]),
    selected, defaults, env.BLASTO_LOCAL_MODE === "true", entitled_apps, resolved,
  ]);
  return { api_version: "1", switcher: { current_app: "admin", revision, entitled_apps, apps: resolved } };
}
