import { r2 } from "./adapters/r2.ts";
import { d1 } from "./adapters/d1.ts";
import { detach, mirror, type Connect, type Session } from "./adapters/mirror.ts";
import { Recovery } from "./migrations.ts";
import { handle } from "./app.ts";
import type { Config } from "./email.ts";
import type { CoreConfig } from "./trust.ts";
import { negotiatedLanguage, DEFAULT_LANGUAGE } from "./languages.ts";
import { translate } from "./i18n.ts";
import { Failure } from "./input.ts";
import { renderHtml } from "./ui.ts";
export interface Env extends Config, CoreConfig {
  BUCKET?: R2Bucket;
  BLASTO_DATABASE?: string;
  DB?: D1Database;
  HYPERDRIVE?: Hyperdrive;
  ADMIN: DurableObjectNamespace;
}
type MySql = (binding: Hyperdrive) => Promise<Session>;
// Unset keeps all state in the Durable Object. An incomplete choice fails instead of falling back.
function database({ BLASTO_DATABASE: choice, DB, HYPERDRIVE }: Env, mysql?: MySql): Connect | undefined {
  if (!choice) return;
  if (choice === "d1" && DB) return () => d1(DB);
  if (choice === "hyperdrive" && HYPERDRIVE && mysql) return () => mysql(HYPERDRIVE);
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
    );
  }
}
export function dispatch(request: Request, api: () => Promise<Response>) {
  const path = new URL(request.url).pathname;
  const negotiated = negotiatedLanguage(request);
  const language = negotiated ?? DEFAULT_LANGUAGE;
  if (path === "/" && request.method === "GET")
    return new Response(renderHtml(language, !!negotiated), {
      headers: {
        Vary: "Accept-Language, Cookie",
        "Content-Language": language,
        "Content-Type": "text/html;charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      },
    });
  if (!path.startsWith("/api/"))
    return new Response(translate(language, "Not found"), { status: 404 });
  return api();
}
export default {
  fetch(request: Request, env: Env) {
    return dispatch(request, () => env.ADMIN.get(env.ADMIN.idFromName("owner")).fetch(request));
  },
};
