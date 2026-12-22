// Local controls for the cost of streaming an image into one shared Wasm page.
import { bindByteExports } from "../examples/bytes.js";
import { bindSharedReport } from "../examples/events/binding.js";
import { rgbaHandler } from "../examples/rgba/stream.js";
import { routes } from "../examples/fused/http.js";

export function pixelStage(api, mode) {
  const kernel = bindByteExports(api)("akashi::rgba::summary");
  if (mode === "full") return kernel;
  if (!["read", "copy", "empty"].includes(mode)) throw new Error("Unknown pixel stage");
  const base = api.__input_base.value;
  const scratch = new Uint8Array(api.memory.buffer, base + 40, kernel.capacity);
  const result = new DataView(api.memory.buffer, base, 24);
  const empty = new Uint8Array();
  return {
    capacity: kernel.capacity,
    run(bytes) {
      if (mode !== "read") scratch.set(bytes);
      // Keep one synchronous call per actual window, including the short tail.
      if (mode === "empty") kernel.run(empty);
      // The control reports complete pixels with zero luma and opacity.
      result.setUint32(0, bytes.length / 4, true);
      return { result };
    },
  };
}

export function pixelWorker(module, mode, windowsPerRead) {
  const api = new WebAssembly.Instance(module).exports;
  const image = rgbaHandler(pixelStage(api, mode), { windowsPerRead });
  const unused = { fetch: () => new Response(null, { status: 404 }) };
  return routes(bindSharedReport(api, "latency"), unused, image, true, windowsPerRead);
}
