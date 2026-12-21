import { readBody } from "../worker/body.js";
import { bindBytes } from "./bytes.js";

export function postBytes(module, name, respond) {
  const kernel = bindBytes(module, name);
  return {
    async fetch(request) {
      if (request.method !== "POST") {
        return new Response(null, { status: 405, headers: { Allow: "POST" } });
      }
      const body = await readBody(request, kernel.capacity);
      if (!body) return new Response(null, { status: 413 });
      // Finish reading before using shared memory. The response must copy
      // anything it needs before the next request reuses the same buffer.
      return respond(kernel.run(body));
    },
  };
}
