import { edgeFastNames, edgeNames, largeNames, selectedVariants } from "./variants.js";
import { execFileSync } from "node:child_process";
import { buildSync } from "esbuild";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const id = randomBytes(6).toString("hex");
const root = resolve("build/staging", id);
const { compatibility_date } = JSON.parse(readFileSync("examples/events/wrangler.jsonc"));
const { wrangler } = JSON.parse(readFileSync("package.json")).devDependencies;

let entries = process.argv.includes("--stats")
  ? [["hono", "bench/events/hono-stats.js"], ["wasm", "examples/reports/worker.js"]]
  : [["hono", "bench/events/hono.js"], ["wasm", "examples/events/worker.js"]];

const adaptive = process.argv.includes("--adaptive");
const transport = process.argv.includes("--transport");
const bodies = process.argv.includes("--bodies");
const histogram = process.argv.includes("--group-histogram");
const batch = process.argv.includes("--batch");
if (batch && !process.argv.includes("--edge-fast")) throw new Error("Use --batch with --edge-fast");
const edgePool = process.argv.includes("--edge-shared");
const fast = edgePool || process.argv.includes("--edge-fast");
const edge = fast || process.argv.includes("--edge");
const large = process.argv.includes("--group-large");
const sizes = process.argv.includes("--group-sizes");
const formats = process.argv.includes("--group-formats");
const shared = process.argv.includes("--group-shared");
const generated = process.argv.includes("--group-generated");
const lines = generated || process.argv.includes("--group-lines");
const groupRuntime = edge || large || sizes || formats || shared || lines || histogram || process.argv.includes("--group-runtime") || process.argv.includes("--group-pool");
const wire = process.argv.includes("--group-wire");
const probe = process.argv.includes("--byob");
if (groupRuntime || wire || process.argv.includes("--group-isolated")) {
  entries = selectedVariants(process.argv).map(name => [name, "bench/groups/" + name + ".js"]);
} else if (process.argv.includes("--group-lookahead")) {
  entries = [["phases", "bench/groups/lookahead.js"]];
} else if (process.argv.includes("--group-prefix")) {
  entries = [["phases", "bench/groups/prefix.js"]];
} else if (process.argv.includes("--group-batched")) {
  entries = [["phases", "bench/groups/batched.js"]];
} else if (process.argv.includes("--group-ordered")) {
  entries = [["phases", "bench/groups/ordered.js"]];
} else if (process.argv.includes("--groups") || process.argv.includes("--group-output") || process.argv.includes("--group-reuse") || process.argv.includes("--group-phases")) {
  entries = selectedVariants(process.argv).map(name => [name, "bench/groups/" + name + ".js"]);
} else if (process.argv.includes("--distribution")) {
  entries = [["hono", "bench/distribution/hono.js"], ["separate", "bench/distribution/separate.js"],
    ["combined", "examples/distribution/worker.js"]];
} else if (probe) {
  entries = [["probe", "bench/byob/worker.js"]];
} else if (bodies) {
  entries = [["stream", false], ["buffered", true]];
} else if (transport) {
  entries = [["hono", "byob"], ["direct", "byob"], ["aligned", "aligned"]];
} else if (process.argv.includes("--pixels")) {
  entries = [["packed", "bench/staging/packed.js"], ["scalar", 4], ["simd", 4]];
} else if (adaptive) {
  entries = [["single", 1], ["double", 2], ["adaptive", "adaptive"]];
} else if (process.argv.includes("--handoff")) {
  entries = [["single", 1], ["double", 2], ["quad", 4]];
} else if (process.argv.includes("--fusion")) {
  entries = [["split", "runtime"], ["fused", "examples/fused/worker.js"]];
} else if (process.argv.includes("--runtime")) {
  entries = [["hono", "bench/staging/runtime-hono.js"], ["standard", "runtime"], ["wasm", "runtime"]];
} else if (process.argv.includes("--hybrid")) {
  entries = [["hono", "bench/events/hono-stats.js"], ["akashi", "latency"], ["hybrid", "latency-hybrid"]];
} else if (process.argv.includes("--buffers")) {
  const revision = "a6b0ecb59c35766162106ddc747a03fdea412f54";
  const previous = resolve(root, "previous");
  // Both Workers import the same report module and binding. Only the Fetch
  // adapter and stream reader come from the fixed-window revision.
  mkdirSync(resolve(previous, "examples/events"), { recursive: true });
  for (const name of ["fetch.js", "stream.js"]) {
    const file = "examples/events/" + name;
    writeFileSync(resolve(previous, file), execFileSync("git", ["show", revision + ":" + file]));
  }
  for (const path of ["build/reports.wasm", "worker/body.js", "examples/reports/worker.js", "examples/events/binding.js"]) {
    const target = resolve(previous, path);
    mkdirSync(resolve(target, ".."), { recursive: true });
    writeFileSync(target, readFileSync(path));
  }
  entries = [["before", "build/staging/" + id + "/previous/examples/reports/worker.js"],
    ["wasm", "examples/reports/worker.js"]];
}

for (const [variant, entry] of entries) {
  const dir = resolve(root, variant);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "package.json"), JSON.stringify({ type: "module", devDependencies: { wrangler } }));
  symlinkSync(resolve("node_modules"), resolve(dir, "node_modules"), "dir");
  const javascriptOnly = ["jsplain", "jspacked", "jsrows", "jscompact", "jsbins", "jswire"].includes(variant);
  const fused = variant === "scalar" ? "fused-scalar-hybrid" : "fused-hybrid";
  const edgeModule = edgePool || variant === "wasmvector" || variant === "wasmfused" ? "edge-fast" : "edge";
  const runtimeModule = edge ? edgeModule + "/worker.wasm" : large || sizes ? "group-sdk/reports.wasm" : formats ? "groups-formats.wasm" : shared ? "groups-shared.wasm" : generated ? "groups-generated.wasm"
    : lines ? (variant === "rasonrows" ? "rason-lines.wasm" : "groups-lines.wasm")
    : histogram ? "groups-histogram.wasm" : "groups-lookahead.wasm";
  const handler = edgePool ? `
    import module from "../../../../build/${runtimeModule}";
    import { sharedEdgeWorker } from "../../../../bench/edge/shared.js";
    const worker = sharedEdgeWorker(module);
  ` : edge ? `
    import { paddedWorker } from "../../../../bench/groups/sizes.js";
    ${javascriptOnly ? `import { jsWorker } from "../../../../bench/edge/control.js";
    const app = jsWorker();` : `import module from "../../../../build/${runtimeModule}";
    import ${variant === "wasmfused" ? '{ fusedWorker as edgeWorker } from "../../../../examples/edge/fast/binding.js"'
      : '{ edgeWorker } from "../../../../examples/edge/wasm.js"'};
    const app = edgeWorker(module${variant === "wasmfused" && batch ? ", { batch: true }" : ""});`}
    const worker = paddedWorker({ ${(fast ? edgeFastNames : edgeNames).indexOf(variant)}: app });
  ` : large ? `
    ${variant === "jsrows" ? "const module = null;" : `import module from "../../../../build/${runtimeModule}";`}
    import { isolatedSizeWorker } from "../../../../bench/groups/sizes.js";
    const worker = isolatedSizeWorker(module, ${largeNames.indexOf(variant)});
  ` : sizes ? `
    import module from "../../../../build/${runtimeModule}";
    import { sizeWorker } from "../../../../bench/groups/sizes.js";
    const worker = sizeWorker(module);
  ` : formats ? `
    import module from "../../../../build/${runtimeModule}";
    import { formatWorker } from "../../../../bench/groups/formats.js";
    const worker = formatWorker(module);
  ` : shared ? `
    import module from "../../../../build/${runtimeModule}";
    import { sharedWorker } from "../../../../bench/groups/shared.js";
    const worker = sharedWorker(module);
  ` : lines && variant !== "jsrows" ? `
    import module from "../../../../build/${runtimeModule}";
    import { lineWorker } from "../../../../bench/groups/runtime.js";
    const worker = lineWorker(module, "${variant}");
  ` : groupRuntime ? (javascriptOnly ? `
    import { runtimeJS } from "../../../../bench/groups/runtime.js";
    const worker = runtimeJS(${variant === "jsrows"});
  ` : `
    import module from "../../../../build/${runtimeModule}";
    import { runtimeWasm, adaptiveWasm } from "../../../../bench/groups/runtime.js";
    const worker = ${variant.startsWith("pool")
      ? `adaptiveWasm(module, ${Number(variant.slice(4))})`
      : variant === "histogram" ? 'runtimeWasm(module, true, "histogram")'
      : `runtimeWasm(module, ${variant === "wasmpool"})`};
  `) : bodies ? `
    import module from "../../../../build/fused-hybrid.wasm";
    import { bodyWorker } from "../../../../bench/staging/bodies.js";
    const worker = bodyWorker(module, ${entry});
  ` : transport ? `
    import module from "../../../../build/fused-hybrid.wasm";
    import { transportWorker, directRoutes } from "../../../../bench/transport.js";
    ${variant === "direct" ? "" : 'import { routes } from "../../../../examples/fused/http.js";'}
    const worker = transportWorker(module, ${variant === "direct" ? "directRoutes" : "routes"}, "${entry}");
  ` : adaptive ? `
    import module from "../../../../build/fused-hybrid.wasm";
    import { observedWorker } from "../../../../bench/staging/adaptive.js";
    const worker = observedWorker(module, ${JSON.stringify(entry)});
  ` : typeof entry === "number" ? `
    import module from "../../../../build/${fused}.wasm";
    import { fusedWorker } from "../../../../examples/fused/http.js";
    const worker = fusedWorker(module, { windowsPerRead: ${entry} });
  ` : entry === "runtime" ? `
    import { runtime } from "../../../../bench/staging/runtime-wasm.js";
    import latency from "../../../../build/latency-hybrid.wasm";
    import words from "../../../../build/words.wasm";
    import rgba from "../../../../build/rgba.wasm";
    const worker = runtime(latency, words, rgba, ${variant !== "standard"});
  ` : entry.endsWith(".js") ? `import worker from "../../../../${entry}";` : `
    import module from "../../../../build/${entry}.wasm";
    import { latencyWorker } from "../../../../examples/rason/http.js";
    const worker = latencyWorker(module, "akashi");
  `;
  writeFileSync(resolve(dir, "worker.js"), `
    import { gate } from "../../../../bench/staging/gate.js";
    ${handler}
    export default gate(worker${large ? ", 2097152" : ""});
  `);
  writeFileSync(resolve(dir, "cloudflare.config.ts"), `
    import * as entrypoint from "./worker.js" with { type: "cf-worker" };
    export default { worker: {
      entrypoint, name: "rattle-stage-${id}-${variant}", compatibilityDate: "${compatibility_date}",
      workersDev: true, previewUrls: false, observability: { enabled: true },
    }};
  `);
  execFileSync("cf", ["build"], { cwd: dir, stdio: "inherit" });
  // Transfer only the deployable modules, without source maps or local paths.
  const output = resolve(dir, ".cloudflare/output/v1/workers/default");
  const config = resolve(output, "worker.config.json");
  const worker = JSON.parse(readFileSync(config));
  for (const [file, data] of Object.entries(worker.manifest.modules)) {
    if (data.type === "sourcemap") {
      unlinkSync(resolve(output, "bundle", file));
      delete worker.manifest.modules[file];
    }
  }
  if (groupRuntime || wire || process.argv.includes("--group-isolated")) {
    const modules = Object.keys(worker.manifest.modules).filter(file => file.endsWith(".wasm"));
    const valid = javascriptOnly ? modules.length === 0
      : modules.length === 1 && readFileSync(resolve(output, "bundle", modules[0]))
        .equals(readFileSync(groupRuntime ? "build/" + runtimeModule : wire ? "build/groups-wire.wasm" : "build/groups-isolated.wasm"));
    if (!valid) {
      throw new Error("Unexpected Wasm payload in " + variant);
    }
  }
  writeFileSync(config, JSON.stringify(worker));
  execFileSync("cf", ["deploy", "--prebuilt", "--dry-run"], { cwd: dir, stdio: "inherit" });
}
const clients = probe ? ["run"] : ["run", "collect", "metrics"];
if (edge) clients.push("edge-lane");
if (large || sizes) clients.push("size-lane");
if (formats) clients.push("format-lane");
for (const file of clients) {
  buildSync({
    entryPoints: [probe ? "bench/byob/run.js" : `bench/staging/${file}.${file.endsWith("-lane") ? "mjs" : "js"}`],
    bundle: true, platform: "node", format: "esm", outfile: resolve(root, file + ".mjs"),
  });
}
console.log(root);
