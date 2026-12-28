import { GroupReadSpare, groupRoutes, readGroupRows } from "../../examples/groups/http.js";
import { compactRoutes } from "../../examples/groups/compact.js";
import { report } from "./js-report.js";
import { bindLines, pooledReader } from "./runtime.js";
import { cellWorker } from "./shared.js";
import { checkedCompact, inflate } from "./wire.js";

export function formatWorker(module) {
  const api = new WebAssembly.Instance(module).exports;
  const json = bindLines(api, "generated");
  const compact = checkedCompact(api, "histogram");
  const binary = { ...json,
    "akashi::events::ranges": compact["akashi::histogram::ranges"],
    "akashi::events::aggregate": compact["akashi::histogram::aggregate"],
  };
  const stats = new WeakMap();
  const spare = new GroupReadSpare((body, hit) => { stats.get(body).spare = hit ? "hit" : "miss"; });

  // Count bytes after decompression and framing, immediately before reduction.
  function observe(read) {
    return (request, consume) => {
      const state = stats.get(request.body);
      return read(request, bytes => {
        state.bytes += bytes.length;
        state.windows++;
        consume(bytes);
      }, spare);
    };
  }
  const text = observe(readGroupRows);
  const gzip = observe((request, consume) => inflate(request.body, consume));
  return cellWorker([
    groupRoutes([["events", report(16, true)]], spare, text),
    compactRoutes(json, ["events"], spare, text),
    compactRoutes(json, ["events"], spare, gzip),
    compactRoutes(binary, ["events"], spare, observe(pooledReader())),
  ], stats, 1024);
}
