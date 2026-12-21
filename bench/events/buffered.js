// Local memory control only. The entire upload and decoded string coexist.
import { Hono } from "hono";
import { js } from "./js.js";

const app = new Hono();
app.post("/events", async c => c.json(js.aggregate(new Uint8Array(await c.req.raw.arrayBuffer()))));
export default app;
