import { readBody } from "../../worker/body.js";

export function createWorker(kernel) {
  return {
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path !== "/valid-json" && path !== "/batch") return new Response(null, { status: 404 });
      if (request.method !== "POST") {
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      }
      const bytes = await readBody(request, kernel.capacity);
      if (!bytes) return new Response(null, { status: 413 });
      // Only borrow shared Wasm memory after all asynchronous input reads.
      if (path === "/batch") return Response.json(kernel.summarize(bytes));
      return kernel.valid(bytes) ? new Response("valid") : new Response("invalid", { status: 400 });
    },
  };
}
