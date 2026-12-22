import { Hono } from "hono";
import { aggregateStream } from "../../examples/events/stream.js";
import { bindReport } from "../../examples/events/binding.js";
import { wordStreamWorker } from "../../examples/words/stream.js";
import { rgbaWorker } from "../../examples/rgba/stream.js";

// Keep the same three routes on every deployment, including the JS control.
export function runtime(latency, words, rgba, byob) {
  const app = new Hono();
  const report = bindReport(latency, "latency");
  const text = wordStreamWorker(words, { byob });
  const image = rgbaWorker(rgba, { byob });
  app.post("/http/latency", c => aggregateStream(c.req.raw.body, report, c.req.raw.headers.get("Content-Length"), byob));
  app.post("/words", c => text.fetch(c.req.raw));
  app.post("/rgba", c => image.fetch(c.req.raw));
  return app;
}
