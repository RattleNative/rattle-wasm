import { Hono } from "hono";
import { aggregateStream } from "../../examples/events/stream.js";
import { stats } from "./stats.js";

const app = new Hono();
app.post("/http/latency", c => aggregateStream(c.req.raw.body, stats, c.req.raw.headers.get("Content-Length")));
export default app;
