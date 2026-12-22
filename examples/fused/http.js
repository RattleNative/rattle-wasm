import { AdaptiveReads, HybridReads, requestBody } from "../../worker/windows.js";
import { Hono } from "hono";
import { bindByteExports } from "../bytes.js";
import { bindSharedReport } from "../events/binding.js";
import { aggregateStream } from "../events/stream.js";
import { wordStreamHandler } from "../words/stream.js";
import { rgbaHandler } from "../rgba/stream.js";

export function fusedWorker(module, options = {}) {
  if (options.windowsPerRead === "adaptive") {
    options = { ...options, windowsPerRead: new AdaptiveReads(options.onReadWidth) };
  }
  if (options.hybrid) options = { ...options, hybrid: new HybridReads(options.hybrid) };
  const api = new WebAssembly.Instance(module).exports;
  const bytes = bindByteExports(api);
  const report = bindSharedReport(api, "latency");
  const text = wordStreamHandler(bytes("akashi::words::count"), options);
  const image = rgbaHandler(bytes("akashi::rgba::summary"), options);
  return routes(report, text, image, options.byob, options.windowsPerRead, options.hybrid);
}

export function routes(report, text, image, byob, windowsPerRead, hybrid) {
  const app = new Hono();
  app.post("/http/latency", c => aggregateStream(requestBody(c.req.raw, hybrid), report,
    c.req.raw.headers.get("Content-Length"), byob, windowsPerRead));
  app.post("/words", c => text.fetch(c.req.raw));
  app.post("/rgba", c => image.fetch(c.req.raw));
  return app;
}
