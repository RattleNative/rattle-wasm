export const edgeFastNames = ["jsplain", "wasmplain", "wasmvector", "wasmfused"];
export const edgeNames = ["jsplain", "wasmplain", "jspacked", "wasmpacked"];
export const largeNames = ["jsrows", "jsonl", "gzip", "compact"];
export const generatedNames = ["jsrows", "ordered", "simdrows", "generated"];
export const lineNames = ["jsrows", "ordered", "simdrows", "rasonrows"];
export const histogramNames = ["jsrows", "jscompact", "wasmpool", "histogram"];
export const poolNames = ["wasmbase", "wasmpool", "pool4", "pool8"];
export const runtimeNames = ["jsrows", "jscompact", "wasmbase", "wasmpool"];

// Only use known variants when constructing the staging hostname pattern.
export function variants(endpoints) {
  const names = Object.hasOwn(endpoints, "edgepool") ? ["edgepool"]
    : Object.hasOwn(endpoints, "wasmfused") ? edgeFastNames
    : Object.hasOwn(endpoints, "jsplain") ? edgeNames
    : Object.hasOwn(endpoints, "compact") ? largeNames
    : Object.hasOwn(endpoints, "sizes") ? ["sizes"]
    : Object.hasOwn(endpoints, "formats") ? ["formats"]
    : Object.hasOwn(endpoints, "shared") ? ["shared"]
    : Object.hasOwn(endpoints, "generated") ? generatedNames
    : Object.hasOwn(endpoints, "simdrows") ? lineNames
    : Object.hasOwn(endpoints, "histogram") ? histogramNames
    : Object.hasOwn(endpoints, "pool4") ? poolNames
    : Object.hasOwn(endpoints, "jsrows") ? runtimeNames
    : Object.hasOwn(endpoints, "jswire") ? ["jswire", "wasmwire"]
    : Object.hasOwn(endpoints, "jsbins") ? ["jsbins", "wasmbins"]
    : Object.hasOwn(endpoints, "phases") ? ["phases"]
    : Object.hasOwn(endpoints, "reused") ? ["hono", "combined", "output", "reused"]
    : Object.hasOwn(endpoints, "output") ? ["hono", "combined", "packed", "output"]
    : Object.hasOwn(endpoints, "combined") ? ["hono", "separate", "combined"]
    : Object.hasOwn(endpoints, "buffered") ? ["stream", "buffered"]
    : Object.hasOwn(endpoints, "aligned") ? ["hono", "direct", "aligned"]
    : Object.hasOwn(endpoints, "simd") ? ["packed", "scalar", "simd"]
    : Object.hasOwn(endpoints, "adaptive") ? ["single", "double", "adaptive"]
    : Object.hasOwn(endpoints, "quad") ? ["single", "double", "quad"]
    : Object.hasOwn(endpoints, "fused") ? ["split", "fused"]
    : Object.hasOwn(endpoints, "standard") ? ["hono", "standard", "wasm"]
    : Object.hasOwn(endpoints, "hybrid") ? ["hono", "akashi", "hybrid"]
    : Object.hasOwn(endpoints, "before") ? ["before", "wasm"] : ["hono", "wasm"];
  if (Object.keys(endpoints).length !== names.length || names.some(n => !Object.hasOwn(endpoints, n))) {
    throw new Error("Expected a complete staging deployment");
  }
  return names;
}

export function selectedVariants(args) {
  if (args.includes("--edge-shared")) return ["edgepool"];
  if (args.includes("--edge-fast")) return edgeFastNames;
  if (args.includes("--edge")) return edgeNames;
  if (args.includes("--group-large")) return largeNames;
  if (args.includes("--group-sizes")) return ["sizes"];
  if (args.includes("--group-formats")) return ["formats"];
  if (args.includes("--group-shared")) return ["shared"];
  if (args.includes("--group-generated")) return generatedNames;
  if (args.includes("--group-lines")) return lineNames;
  if (args.includes("--group-histogram")) return histogramNames;
  if (args.includes("--group-pool")) return poolNames;
  if (args.includes("--group-runtime")) return runtimeNames;
  if (args.includes("--group-lookahead")) return ["phases"];
  if (args.includes("--group-wire")) return ["jswire", "wasmwire"];
  if (args.includes("--group-isolated")) return ["jsbins", "wasmbins"];
  if (args.includes("--group-phases") || args.includes("--group-ordered") || args.includes("--group-batched") || args.includes("--group-prefix")) return ["phases"];
  if (args.includes("--group-reuse")) return ["hono", "combined", "output", "reused"];
  if (args.includes("--group-output")) return ["hono", "combined", "packed", "output"];
  if (args.includes("--groups") || args.includes("--distribution")) return ["hono", "separate", "combined"];
  if (args.includes("--bodies")) return ["stream", "buffered"];
  if (args.includes("--transport")) return ["hono", "direct", "aligned"];
  if (args.includes("--pixels")) return ["packed", "scalar", "simd"];
  if (args.includes("--adaptive")) return ["single", "double", "adaptive"];
  if (args.includes("--handoff")) return ["single", "double", "quad"];
  if (args.includes("--fusion")) return ["split", "fused"];
  if (args.includes("--runtime")) return ["hono", "standard", "wasm"];
  if (args.includes("--hybrid")) return ["hono", "akashi", "hybrid"];
  return args.includes("--buffers") ? ["before", "wasm"] : ["hono", "wasm"];
}
