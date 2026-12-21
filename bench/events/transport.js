import reports from "../../build/reports.wasm";
import { bindEvents, bodyLimit } from "../../examples/events/binding.js";

export function transport(createWorker, mode) {
  let kernel;
  if (mode === "read" || mode === "copy") {
    // Only the benchmark's 64-byte lines qualify for this framing control.
    // Return the record count so the client can detect any dropped windows.
    const memory = new WebAssembly.Instance(reports).exports.memory;
    const scratch = new Uint8Array(memory.buffer, memory.buffer.byteLength - bodyLimit - 1);
    function frame(bytes) {
      if (mode === "copy") {
        scratch.set(bytes);
        bytes = scratch.subarray(0, bytes.length);
      }
      const consumed = bytes.lastIndexOf(10) + 1;
      return { records: consumed / 64, matched: 0, sum: 0, min: null, max: null, consumed };
    }
    kernel = { capacity: bodyLimit, operation: "stats", aggregate: frame, prefix: frame };
  } else {
    kernel = bindEvents(reports).schema("latency");
  }
  // Use the same route and Fetch adapter for all measurements.
  return createWorker({ schema: () => kernel }, { "/http/latency": "latency" });
}
