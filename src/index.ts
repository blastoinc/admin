import { invoke } from "./blasto-runtime.ts";
import { appIcons } from "./app-icons.ts";
import { r2 } from "./adapters/r2.ts";
import { d1 } from "./adapters/d1.ts";
import { detach, mirror, type Connect, type Session } from "./adapters/mirror.ts";
import { Recovery } from "./migrations.ts";
import { handle } from "./app.ts";
import type { Config } from "./email.ts";
import type { CoreConfig } from "./trust.ts";
import type { SsoConfig } from "./core-sso.ts";
import { negotiatedLanguage, normalizeLanguage, DEFAULT_LANGUAGE, type Language } from "./languages.ts";
import { translate } from "./i18n.ts";
import { call, Failure } from "./rules.ts";
import { renderHtml } from "./ui.ts";
import { renderDevice } from "./device-page.ts";
import { switcherApps } from "./app-switcher.ts";
import { turnstileSiteKey, type TurnstileConfig } from "./turnstile.ts";
export interface Env extends Config, CoreConfig, SsoConfig {
  BUCKET?: R2Bucket;
  BLASTO_DATABASE?: string;
  DB?: D1Database;
  HYPERDRIVE?: Hyperdrive;
  ADMIN: DurableObjectNamespace;
}
type MySql = (binding: Hyperdrive) => Promise<Session>;
// Unset keeps all state in the Durable Object. An incomplete choice fails instead of falling back.
function database({ BLASTO_DATABASE: choice, DB, HYPERDRIVE }: Env, mysql?: MySql): Connect | undefined {
  const kind = call("request.workerDatabase", choice ?? "", !!DB, !!(HYPERDRIVE && mysql));
  if (!kind) return;
  if (kind === "d1" && DB) return () => d1(DB);
  if (kind === "hyperdrive" && HYPERDRIVE && mysql) return () => mysql(HYPERDRIVE);
  return async () => {
    throw new Failure("DATABASE_NOT_CONFIGURED", 503);
  };
}
export class AdminDO {
  private recovery?: Recovery;
  private database?: ReturnType<typeof mirror>;
  constructor(
    private state: DurableObjectState,
    private env: Env,
    mysql?: MySql,
  ) {
    const connect = database(env, mysql);
    if (connect) this.database = mirror(state.storage, connect, () => this.recovery?.reset());
    else if (state.storage.sql) detach(state.storage);
    if (state.storage.sql)
      this.recovery = new Recovery(this.database?.storage ?? state.storage);
  }
  private async run<T>(fn: () => Promise<T>): Promise<T> {
    const { database, state } = this;
    if (!database) return state.blockConcurrencyWhile(fn);
    // An error that escapes the gate resets the object, so carry it out as a value.
    const result = await state.blockConcurrencyWhile(() =>
      database.run(fn).then((value) => ({ value }), (error: unknown) => ({ error })));
    if ("error" in result) throw result.error;
    return result.value;
  }
  fetch(request: Request) {
    return handle(
      request,
      this.database?.storage.kv ?? this.state.storage.kv,
      this.env.BUCKET ? { ...this.env, OBJECTS: r2(this.env.BUCKET) } : this.env,
      (fn) => this.run(fn),
      (fn) => this.state.storage.transactionSync(fn),
      this.recovery,
      (task) => this.state.waitUntil?.(task),
      (this.database?.storage ?? this.state.storage).sql,
    );
  }
}
function html(body: string, language: Language, headers: Record<string, string> = {}, siteKey = "") {
  return new Response(body, {
    headers: {
      ...headers,
      Vary: "Accept-Language, Cookie",
      "Content-Language": language,
      "Content-Type": "text/html;charset=utf-8",
      "Content-Security-Policy": call("request.pagePolicy", !!siteKey),
    },
  });
}
export function dispatch(request: Request, api: () => Promise<Response>, env: TurnstileConfig & Config & CoreConfig & SsoConfig = {}) {
  const url = new URL(request.url);
  const { pathname: path, searchParams } = url;
  if (request.method === "GET" && path.startsWith("/app-icons/")) {
    const icon = appIcons.get(call("route.icon", path));
    if (icon) return new Response(icon, { headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    } });
  }
  const route = invoke("route", request.method + " " + path);
  if (route === "health")
    return new Response(invoke("health"), { headers: { "Content-Type": "application/json" } });
  const negotiated = negotiatedLanguage(request);
  const language = negotiated ?? DEFAULT_LANGUAGE;
  const siteKey = turnstileSiteKey(env);
  const apps = switcherApps(env, url);
  if (route === "dashboard") {
    // Core sign-in checks the Admin session first, so a signed-in browser never loads the sign-in card.
    if (env.CORE_SSO_URL) {
      return api().then((gate) => gate.status === 204
        ? html(renderHtml(language, !!negotiated, siteKey, apps), language, {}, siteKey)
        : gate);
    }
    return html(renderHtml(language, !!negotiated, siteKey, apps), language, {}, siteKey);
  }
  if (route === "device") {
    // The link carries the language of the installer that opened it.
    const chosen = normalizeLanguage(searchParams.get("lang")) ?? language;
    return html(renderDevice(chosen, searchParams.get("code") ?? "", siteKey, apps), chosen,
      { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }, siteKey);
  }
  if (route !== "api")
    return new Response(translate(language, "Not found"), { status: 404 });
  return api();
}
export default {
  fetch(request: Request, env: Env) {
    return dispatch(request, () => env.ADMIN.get(env.ADMIN.idFromName("owner")).fetch(request), env);
  },
};
