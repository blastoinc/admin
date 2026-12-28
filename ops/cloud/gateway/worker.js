import program from "../../../generated/blasto/gateway.wasm";
import { run } from "../../../src/wasi.ts";

// The only public entry to a managed Core. It proves that a request came through
// this Worker. Core checks that proof and the workspace address, and refuses the rest.
export default {
  async fetch(request, env) {
    const route = run(program, "route", JSON.stringify({ core: !!env.CORE_SERVICE, secret: !!env.BLASTO_GATEWAY_SECRET }));
    if (route !== "forward") return new Response(null, { status: Number(route) });
    const headers = new Headers(request.headers);
    headers.set("X-Blasto-Gateway", env.BLASTO_GATEWAY_SECRET);
    return env.CORE_SERVICE.fetch(new Request(request, { headers, redirect: "manual" }));
  },
};
