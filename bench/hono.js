import { Hono } from "hono";
import { readBody } from "../worker/body.js";

const app = new Hono();
app.get("/health", c => c.text("ok"));
app.get("/api/:id", c => c.json({ id: c.req.param("id") }));
app.post("/size", async c => {
  const body = await readBody(c.req.raw);
  return body ? c.text(String(body.length)) : c.body(null, 413);
});
const decoder = new TextDecoder("utf-8", { fatal: true });
app.post("/valid-json", async c => {
  const body = await readBody(c.req.raw);
  if (!body) return c.body(null, 413);
  try {
    JSON.parse(decoder.decode(body));
    return c.text("valid");
  } catch {
    return c.text("invalid", 400);
  }
});
app.get("/info/:id", c => {
  c.header("X-Trace", c.req.header("X-Trace") ?? "none");
  return c.json({ id: c.req.param("id"), q: c.req.query("q") ?? "" });
});
export default app;
