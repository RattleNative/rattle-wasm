import { Hono } from "hono";
import { readBody } from "../../worker/body.js";
import { js } from "./validate.js";

const app = new Hono();
app.post("/valid-json", async c => {
  const bytes = await readBody(c.req.raw, js.capacity);
  if (!bytes) return c.body(null, 413);
  return js.valid(bytes) ? c.text("valid") : c.text("invalid", 400);
});
app.post("/batch", async c => {
  const bytes = await readBody(c.req.raw, js.capacity);
  if (!bytes) return c.body(null, 413);
  return c.json(js.summarize(bytes));
});
export default app;
