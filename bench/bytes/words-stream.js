import { Hono } from "hono";
import { countStream } from "../../examples/words/stream.js";
import { count } from "./count.js";

const app = new Hono();
app.post("/", c => countStream(c.req.raw.body, 32728, count));
export default app;
