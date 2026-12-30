import { invoke } from "./blasto-runtime.ts";
import { appIcons } from "./app-icons.ts";
import { r2 } from "./adapters/r2.ts";
import { d1, within } from "./adapters/d1.ts";
import { detach, mirror, Stalled, type Connect, type Session } from "./adapters/mirror.ts";
import { Recovery } from "./migrations.ts";
import { acceptHeld, failure, handle, signupCors } from "./app.ts";
import { heldSignups, reclaim, release, type Entry } from "./signup.ts";
import type { Config } from "./email.ts";
import type { SsoConfig } from "./core-sso.ts";
import { negotiatedLanguage, normalizeLanguage, DEFAULT_LANGUAGE, type Language } from "./languages.ts";
import { translate } from "./i18n.ts";
import { call, Failure, flag, recall } from "./rules.ts";
import { renderHtml } from "./ui.ts";
import { renderDevice } from "./device-page.ts";
import { assetAnswer, hashAssets } from "./assets.ts";
import { switcherApps } from "./app-switcher.ts";
import { turnstileSiteKey, type TurnstileConfig } from "./turnstile.ts";
export interface Env extends Config, SsoConfig {
  BUCKET?: R2Bucket;
  BLASTO_DATABASE?: string;
  DB?: D1Database;
  HYPERDRIVE?: Hyperdrive;
  ADMIN: DurableObjectNamespace;
}
// Each call needs a new stub, because an error breaks the old one.
const object = ({ ADMIN }: Env, name: "owner" | "held") => ADMIN.get(ADMIN.idFromName(name));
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
  private stalled?: Stalled;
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
    // A stalled database needs that reset. Otherwise Cloudflare does it after 30 seconds.
    const result = await state.blockConcurrencyWhile(() =>
      database.run(fn).then((value) => ({ value }), (error: unknown) => {
        if (!(error instanceof Stalled)) return { error };
        console.error("Admin restarts", error.message);
        throw this.stalled = error;
      }));
    if ("error" in result) throw result.error;
    return result.value;
  }
  /**
   * Runs in the "held" object, which never waits for the database. It checks and keeps a signup
   * in its own storage, and its alarm copies the signup to the "owner" object.
   */
  private hold(request: Request) {
    const { state, state: { storage } } = this;
    return handle(request, storage.kv, { ...this.env, HOLDING: true }, (fn) =>
      state.blockConcurrencyWhile(async () => {
        const result = await fn();
        const due = Date.now() + Number(recall("signup.retry"));
        const alarm = await storage.getAlarm();
        if (alarm === null || alarm > due) await storage.setAlarm(due);
        return result;
      }), (fn) => storage.transactionSync(fn));
  }
  async alarm() {
    const { storage, storage: { kv } } = this.state;
    // Set the next attempt first, so that an interruption never leaves a signup behind.
    await storage.setAlarm(Date.now() + Number(recall("signup.retry")));
    try {
      for (let entries; (entries = heldSignups(kv)).length;) {
        const { status } = await object(this.env, "owner")
          .fetch("https://admin/held", { method: "POST", body: JSON.stringify(entries) });
        // During a release the owner object can still run a version that does not know this path.
        if (status !== 204) throw Error("Owner object returned " + status);
        storage.transactionSync(() => entries.forEach((entry) => release(kv, entry)));
      }
    } catch (error) {
      console.error("Admin still holds signups", (error as Error).message);
      return;
    }
    if (reclaim(kv)) await storage.setAlarm(Date.now() + Number(recall("limit.longest")));
    else await storage.deleteAlarm();
  }
  async fetch(request: Request) {
    // dispatch forwards only / and /api/, so callers cannot reach these two paths.
    const url = new URL(request.url);
    if (url.pathname.startsWith("/hold/"))
      return this.hold(new Request(url.origin + url.pathname.slice("/hold".length), request));
    if (url.pathname === "/held") {
      const { storage } = this.database ?? this.state;
      await acceptHeld(await request.json<Entry[]>(), storage.kv, this.env, (fn) => this.run(fn),
        (fn) => this.state.storage.transactionSync(fn), this.recovery, (task) => this.state.waitUntil?.(task));
      return new Response(null, { status: 204 });
    }
    const response = await handle(
      request,
      this.database?.storage.kv ?? this.state.storage.kv,
      this.env.BUCKET ? { ...this.env, OBJECTS: r2(this.env.BUCKET) } : this.env,
      (fn) => this.run(fn),
      (fn) => this.state.storage.transactionSync(fn),
      this.recovery,
      (task) => this.state.waitUntil?.(task),
      (this.database?.storage ?? this.state.storage).sql,
    );
    if (this.stalled) throw this.stalled;
    return response;
  }
}
function html(body: string, language: Language, headers: Record<string, string> = {}, siteKey = "") {
  return new Response(body, {
    headers: {
      ...headers,
      "Cache-Control": recall("delivery.cache", "page", false),
      Vary: "Accept-Language, Cookie",
      "Content-Language": language,
      "Content-Type": "text/html;charset=utf-8",
      "Content-Security-Policy": call("request.pagePolicy", !!siteKey),
    },
  });
}
export async function dispatch(request: Request, api: () => Promise<Response>, env: TurnstileConfig & Config & SsoConfig = {}) {
  const url = new URL(request.url);
  const { pathname: path, searchParams } = url;
  if (request.method === "GET" && path.startsWith("/app-icons/")) {
    const icon = appIcons.get(call("route.icon", path));
    if (icon) return new Response(icon, { headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": recall("delivery.cache", "icon", false),
      "X-Content-Type-Options": "nosniff",
    } });
  }
  if (request.method === "GET" && path.startsWith("/assets/")) {
    const file = recall("delivery.asset", path);
    if (file) return assetAnswer(file, searchParams.get("v"), request.headers.get("If-None-Match"));
  }
  const route = invoke("route", request.method + " " + path);
  if (route === "health")
    return new Response(invoke("health"), { headers: {
      "Content-Type": "application/json", "Cache-Control": recall("delivery.cache", "api", false),
    } });
  const negotiated = negotiatedLanguage(request);
  const language = negotiated ?? DEFAULT_LANGUAGE;
  const siteKey = turnstileSiteKey(env);
  const apps = switcherApps(env, url);
  if (route === "dashboard") {
    // Core sign-in checks the Admin session first, so a signed-in browser never loads the sign-in card.
    if (env.CORE_SSO_URL) {
      const gate = await api();
      if (gate.status !== 204) return gate;
    }
    await hashAssets();
    return html(renderHtml(language, !!negotiated, siteKey, apps), language, {}, siteKey);
  }
  if (route === "device") {
    // The link carries the language of the installer that opened it.
    const chosen = normalizeLanguage(searchParams.get("lang")) ?? language;
    await hashAssets();
    return html(renderDevice(chosen, searchParams.get("code") ?? "", siteKey, apps), chosen,
      { "Referrer-Policy": "no-referrer" }, siteKey);
  }
  if (route !== "api")
    return new Response(translate(language, "Not found"), {
      status: 404, headers: { "Cache-Control": recall("delivery.cache", "missing", false) },
    });
  return api();
}
export default {
  fetch(request: Request, env: Env) {
    const admin = (request: Request) => object(env, "owner").fetch(request);
    return dispatch(request, async () => {
      const copy = request.clone();
      const { origin, pathname } = new URL(request.url);
      const again = flag("route.repeatable", request.method, pathname);
      try {
        if (flag("route.holdable", request.method, pathname)) {
          try {
            const answer = await within("answer", admin(request));
            const { error = "" } = answer.status === 503 ? await answer.clone().json<{ error?: string }>() : {};
            if (!flag("signup.hold", error)) return answer;
          } catch (error) {
            console.error("Admin did not answer a signup", (error as Error).message);
          }
          console.warn("Admin holds a signup");
          return await object(env, "held").fetch(new Request(origin + "/hold" + pathname, copy.clone()));
        }
        try {
          return await admin(request);
        } catch (error) {
          if (!again || (error as { overloaded?: boolean }).overloaded) throw error;
          return await admin(copy.clone());
        }
      } catch (error) {
        console.error("Admin request failed", (error as Error).message);
        const body = await copy.json().catch(() => null) as { locale?: unknown } | null;
        const locale = normalizeLanguage(body?.locale) ?? negotiatedLanguage(request) ?? DEFAULT_LANGUAGE;
        const response = failure(new Failure("DATABASE_UNAVAILABLE", 503), request, locale);
        return signupCors(request, response, env);
      }
    }, env);
  },
};
