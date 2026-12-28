// Keep the benchmark separate from production routes and reject unrelated traffic.
export function gate(worker, maxBytes = 1024 * 1024) {
  let first = true;
  return {
    async fetch(request, env, ctx) {
      if (!env.STAGE_KEY || request.headers.get("X-Stage-Key") !== env.STAGE_KEY) {
        return new Response(null, { status: 404 });
      }
      const length = request.headers.get("Content-Length");
      if (!length || Number(length) > maxBytes) return new Response(null, { status: 413 });
      const initial = first;
      first = false;
      const response = await worker.fetch(request, env, ctx);
      response.headers.set("X-Stage-First", initial ? "1" : "0");
      return response;
    },
  };
}
