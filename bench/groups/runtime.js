import { adaptiveGroupReader, GroupReadSpare, groupRoutes, groupWindow, readGroupRows } from "../../examples/groups/http.js";
import { compactRoutes } from "../../examples/groups/compact.js";
import { binaryReport, report } from "./js-report.js";
import { checkedCompact, readBinary } from "./wire.js";

// One medium or large upload can borrow the full four-window buffer.
// Concurrent uploads retain the default length-based sizing. Release the
// reservation even after a transferred buffer is lost to a failed read.
export function pooledReader() {
  let busy = false;
  return async (request, consume, spare) => {
    const length = Number(request.headers.get("Content-Length"));
    const reserve = !busy && Number.isSafeInteger(length) && length >= 2 * groupWindow;
    if (!reserve) return readBinary(request, consume, undefined, true, length, true);
    busy = true;
    try {
      return await readBinary(request, consume, spare, true, null, true);
    } finally {
      busy = false;
    }
  };
}

// Report actual BYOB reuse per body, including overlapping requests.
function observe(makeApp) {
  const hits = new WeakMap();
  const reads = new GroupReadSpare((body, hit) => hits.set(body, hit ? "hit" : "miss"));
  const app = makeApp(reads);
  return {
    async fetch(request, env, ctx) {
      const body = request.body;
      const response = await app.fetch(request, env, ctx);
      response.headers.set("X-Stage-Spare", hits.get(body) ?? "sized");
      return response;
    },
  };
}

export function runtimeJS(json) {
  const reducer = json ? report(16, true) : binaryReport(true);
  return observe(reads => groupRoutes([["events", reducer]], reads, json ? readGroupRows : pooledReader()));
}

export function runtimeWasm(module, pooled, name = "lookahead") {
  const api = checkedCompact(new WebAssembly.Instance(module).exports, name);
  return observe(reads => compactRoutes(api, [name], reads, pooled ? pooledReader() : readBinary));
}

export function adaptiveWasm(module, slots) {
  const api = checkedCompact(new WebAssembly.Instance(module).exports, "lookahead");
  return observe(({ onTake }) => {
    const reader = adaptiveGroupReader({
      maxBytes: slots * 4 * groupWindow,
      onTake,
      read: (request, consume, spare, length) => readBinary(request, consume, spare, true, length, true),
    });
    return compactRoutes(api, ["lookahead"], undefined, reader);
  });
}

// Bind both crate namespaces to the same route and output ABI once at
// startup. All JSONL variants use the same reader and unpadded response.
export function lineWorker(module, variant) {
  const bound = bindLines(new WebAssembly.Instance(module).exports, variant);
  return observe(reads => compactRoutes(bound, ["events"], reads));
}

export function bindLines(api, variant) {
  const crate = variant === "rasonrows" ? "rason" : "akashi";
  const kernel = crate + (variant === "ordered" ? "::auto16::" : variant === "generated" ? "::generated::" : "::lines::");
  return {
    memory: api.memory,
    __input_base: api.__input_base,
    "akashi::events::ranges": api[kernel + "ranges"],
    "akashi::events::aggregate": api[kernel + "aggregate"],
    "akashi::group_output::encode": api[crate + "::group_output::encode"],
  };
}
