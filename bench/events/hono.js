import { Hono } from "hono";
import { readBody } from "../../worker/body.js";
import { aggregateStream } from "../../examples/events/stream.js";
import { js } from "./js.js";

const app = new Hono();
app.post("/field", async c => {
  const key = c.req.query("key");
  if (key === undefined) return c.body(null, 400);
  const bytes = await readBody(c.req.raw, js.capacity);
  if (!bytes) return c.body(null, 413);
  const { status, body } = js.field(bytes, key);
  if (status !== 200) return c.body(null, status);
  return c.body(body, 200, { "Content-Type": "application/json" });
});
app.post("/events", c => aggregateStream(c.req.raw.body, js, c.req.raw.headers.get("Content-Length")));
export default app;
