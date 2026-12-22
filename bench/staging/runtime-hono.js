import { Hono } from "hono";
import { aggregateStream } from "../../examples/events/stream.js";
import { countStream } from "../../examples/words/stream.js";
import { summarizeStream } from "../../examples/rgba/stream.js";
import { count } from "../bytes/count.js";
import { summarize } from "../bytes/rgba.js";
import { stats } from "../events/stats.js";

const app = new Hono();
app.post("/http/latency", c => aggregateStream(c.req.raw.body, stats, c.req.raw.headers.get("Content-Length")));
app.post("/words", c => countStream(c.req.raw.body, 32728, count));
app.post("/rgba", c => summarizeStream(c.req.raw.body, 32728, summarize));
export default app;
