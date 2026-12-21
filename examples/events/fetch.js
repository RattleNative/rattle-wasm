import { readBody } from "../../worker/body.js";
import { aggregateStream } from "./stream.js";

export function createWorker(kernel) {
  return {
    async fetch(request) {
      const url = new URL(request.url);
      const field = url.pathname === "/field";
      if (!field && url.pathname !== "/events") return new Response(null, { status: 404 });
      if (request.method !== "POST") {
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      }
      if (!field) return aggregateStream(request.body, kernel);
      const key = url.searchParams.get("key");
      if (key === null) return new Response(null, { status: 400 });
      // Finish all asynchronous reads before touching the shared Wasm instance.
      const bytes = await readBody(request, kernel.capacity);
      if (!bytes) return new Response(null, { status: 413 });
      const { status, body } = kernel.field(bytes, key);
      if (status !== 200) return new Response(null, { status });
      return new Response(body, { headers: { "Content-Type": "application/json" } });
    },
  };
}
