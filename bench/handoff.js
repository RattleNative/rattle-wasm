import { bodyLimit, bindSharedReport } from "../examples/events/binding.js";
import { routes } from "../examples/fused/http.js";
import { countStream } from "../examples/words/stream.js";
import { summarizeStream } from "../examples/rgba/stream.js";
import { count } from "./bytes/count.js";
import { summarize } from "./bytes/rgba.js";
import { stats } from "./events/stats.js";

// Match the fused Worker's reader, window limits, routes, and reducers.
export function javascript(windowsPerRead, imageSummary = summarize) {
  function options(request) {
    return { windowsPerRead, lengthHint: windowsPerRead > 1 ? request.headers.get("Content-Length") : undefined };
  }
  const text = { fetch: req => countStream(req.body, 32728, count, options(req)) };
  const image = { fetch: req => summarizeStream(req.body, 32728, imageSummary, options(req)) };
  return routes(stats, text, image, true, windowsPerRead);
}

// Fixed-width JSON control only. The client checks the number of 64-byte rows.
// Keep the same module and response shape while adding one step at a time.
export function framing(module, mode, windowsPerRead) {
  const api = new WebAssembly.Instance(module).exports;
  const report = bindSharedReport(api, "latency");
  const scratch = new Uint8Array(api.memory.buffer, api.memory.buffer.byteLength - bodyLimit - 1);
  const empty = new Uint8Array();
  function frame(bytes, prefix) {
    if (mode !== "read") {
      scratch.set(bytes);
      bytes = scratch.subarray(0, bytes.length);
    }
    const part = mode === "empty"
      ? (prefix ? report.prefix(empty) : report.aggregate(empty))
      : { records: 0, matched: 0, sum: 0, min: null, max: null };
    part.consumed = bytes.lastIndexOf(10) + 1;
    part.records += part.consumed / 64;
    return part;
  }
  const kernel = {
    capacity: bodyLimit, operation: "stats",
    prefix: bytes => frame(bytes, true), aggregate: bytes => frame(bytes, false),
  };
  const unused = { fetch: () => new Response(null, { status: 404 }) };
  return routes(kernel, unused, unused, true, windowsPerRead);
}
