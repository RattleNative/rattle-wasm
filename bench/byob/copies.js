import { bindByteExports } from "../../examples/bytes.js";
import { bindSharedReport } from "../../examples/events/binding.js";
import { routes } from "../../examples/fused/http.js";
import { wordStreamHandler } from "../../examples/words/stream.js";
import { rgbaHandler } from "../../examples/rgba/stream.js";

// Amplify writes to the real destination without changing the body reader,
// kernel calls, or response. The final write always belongs to the binding.
export function copyWorker(module, extra) {
  const api = new WebAssembly.Instance(module).exports;
  const bytes = bindByteExports(api);
  const report = bindSharedReport(api, "latency");
  const memory = api.memory.buffer;

  function amplify(capacity, call) {
    const input = new Uint8Array(memory, memory.byteLength - capacity);
    return block => {
      for (let i = 0; i < extra; i++) input.set(block);
      return call(block);
    };
  }

  function byteKernel(name) {
    const { capacity, run } = bytes(name);
    return { capacity, run: amplify(capacity, run) };
  }

  const options = { windowsPerRead: 4 };
  const text = wordStreamHandler(byteKernel("akashi::words::count"), options);
  const image = rgbaHandler(byteKernel("akashi::rgba::summary"), options);
  return routes({
    ...report,
    prefix: amplify(report.capacity + 1, report.prefix),
    aggregate: amplify(report.capacity, report.aggregate),
  }, text, image, true, options.windowsPerRead);
}
