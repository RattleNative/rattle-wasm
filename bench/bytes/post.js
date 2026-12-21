import { Hono } from "hono";
import { readBody } from "../../worker/body.js";

// Match the Wasm Workers' byte limits and request reader.
export function post(limit, respond) {
  const app = new Hono();
  app.post("/", async c => {
    const bytes = await readBody(c.req.raw, limit);
    return bytes ? respond(bytes) : new Response(null, { status: 413 });
  });
  return app;
}
