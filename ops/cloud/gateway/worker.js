// The only public entry to a managed Core. It proves that a request came through
// this Worker. Core checks that proof and the workspace address, and refuses the rest.
export default {
  async fetch(request, env) {
    // Maintenance runs this Worker without a Core binding.
    if (!env.CORE_SERVICE || !env.BLASTO_GATEWAY_SECRET) return new Response(null, { status: 503 });
    const headers = new Headers(request.headers);
    headers.set("X-Blasto-Gateway", env.BLASTO_GATEWAY_SECRET);
    return env.CORE_SERVICE.fetch(new Request(request, { headers, redirect: "manual" }));
  },
};
