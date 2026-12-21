// Reproduce the former single-buffer route with the current Wasm binary.
import events from "../../build/events.wasm";
import { bindEvents } from "../../examples/events/binding.js";
import { readBody } from "../../worker/body.js";

const kernel = bindEvents(events);
export default {
  async fetch(request) {
    if (new URL(request.url).pathname !== "/events") return new Response(null, { status: 404 });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const bytes = await readBody(request, kernel.capacity);
    if (!bytes) return new Response(null, { status: 413 });
    return Response.json(kernel.aggregate(bytes));
  },
};
