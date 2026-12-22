import { fusedWorker } from "../../examples/fused/http.js";

// Keep width telemetry inside the gated experiment. Associate the decision
// with the request body so concurrent reads cannot overwrite each other.
export function observedWorker(module, windowsPerRead) {
  const widths = new WeakMap();
  const app = fusedWorker(module, {
    windowsPerRead,
    onReadWidth(body, width) { widths.set(body, width); },
  });
  return {
    async fetch(request, env, ctx) {
      const body = request.body;
      const response = await app.fetch(request, env, ctx);
      const width = windowsPerRead === "adaptive" ? widths.get(body) : windowsPerRead;
      response.headers.set("X-Stage-Width", String(width));
      return response;
    },
  };
}
