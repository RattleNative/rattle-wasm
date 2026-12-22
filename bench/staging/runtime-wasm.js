import { routes } from "../../examples/fused/http.js";
import { bindReport } from "../../examples/events/binding.js";
import { wordStreamWorker } from "../../examples/words/stream.js";
import { rgbaWorker } from "../../examples/rgba/stream.js";

// Keep the same three routes on every deployment, including the JS control.
export function runtime(latency, words, rgba, byob) {
  const report = bindReport(latency, "latency");
  const text = wordStreamWorker(words, { byob });
  const image = rgbaWorker(rgba, { byob });
  return routes(report, text, image, byob);
}
