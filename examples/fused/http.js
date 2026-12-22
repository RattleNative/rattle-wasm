import { Hono } from "hono";
import { bindByteExports } from "../bytes.js";
import { bindSharedReport } from "../events/binding.js";
import { aggregateStream } from "../events/stream.js";
import { wordStreamHandler } from "../words/stream.js";
import { rgbaHandler } from "../rgba/stream.js";

export function fusedWorker(module) {
  const api = new WebAssembly.Instance(module).exports;
  const bytes = bindByteExports(api);
  const report = bindSharedReport(api, "latency");
  const text = wordStreamHandler(bytes("akashi::words::count"));
  const image = rgbaHandler(bytes("akashi::rgba::summary"));
  return routes(report, text, image, true);
}

export function routes(report, text, image, byob) {
  const app = new Hono();
  app.post("/http/latency", c => aggregateStream(c.req.raw.body, report, c.req.raw.headers.get("Content-Length"), byob));
  app.post("/words", c => text.fetch(c.req.raw));
  app.post("/rgba", c => image.fetch(c.req.raw));
  return app;
}
