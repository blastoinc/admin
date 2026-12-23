import { r2 } from "./adapters/r2.ts";
import { Recovery } from "./migrations.ts";
import { handle } from "./app.ts";
import type { Config } from "./email.ts";
import type { CoreConfig } from "./trust.ts";
import { negotiatedLanguage, DEFAULT_LANGUAGE } from "./languages.ts";
import { translate } from "./i18n.ts";
import { renderHtml } from "./ui.ts";
interface Env extends Config, CoreConfig {
  BUCKET?: R2Bucket;
  ADMIN: DurableObjectNamespace;
}
export class AdminDO {
  private recovery?: Recovery;
  constructor(
    private state: DurableObjectState,
    private env: Env,
  ) {
    if (state.storage.sql) this.recovery = new Recovery(state.storage);
  }
  fetch(request: Request) {
    return handle(
      request,
      this.state.storage.kv,
      this.env.BUCKET ? { ...this.env, OBJECTS: r2(this.env.BUCKET) } : this.env,
      (fn) => this.state.blockConcurrencyWhile(fn),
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
