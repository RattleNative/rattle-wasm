import { fusedWorker } from "../../examples/fused/http.js";

// Only the controlled fixture generator can call this gated benchmark.
// Never accept a client-supplied size as an enforced limit on a public route.
export function bodyWorker(module, buffered) {
  const selected = new WeakSet();
  const app = fusedWorker(module, {
    windowsPerRead: 4,
    hybrid: buffered ? {
      maxBytes: 65536, maxConcurrent: 8,
      boundFor: request => Number(request.headers.get("X-Stage-Bytes")),
      onBuffered: request => selected.add(request),
    } : undefined,
  });
  return {
    async fetch(request, env, ctx) {
      const response = await app.fetch(request, env, ctx);
      response.headers.set("X-Stage-Read", selected.has(request) ? "buffer" : "stream");
      return response;
    },
  };
}
