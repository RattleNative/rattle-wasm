import { bindReport } from "../events/binding.js";
import { aggregateStream } from "../events/stream.js";

export function latencyWorker(module, namespace) {
  const kernel = bindReport(module, "latency", namespace);
  return {
    async fetch(request) {
      if (new URL(request.url).pathname !== "/http/latency") return new Response(null, { status: 404 });
      if (request.method !== "POST") {
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      }
      return aggregateStream(request.body, kernel, request.headers.get("Content-Length"));
    },
  };
}
