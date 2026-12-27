import { compactRoutes } from "../../examples/groups/compact.js";
import { GroupReadSpare } from "../../examples/groups/http.js";
import { caseWorker } from "./ordered-probe.js";
import { checkedCompact, readWire } from "./wire.js";

const formats = ["binary", "compact", "lookahead"];
export const decoderCases = ["", "-long"].flatMap(suffix => formats.map(name => ({
  name, label: name + suffix, type: "application/octet-stream",
})));

export function decoderWorker(module) {
  const api = checkedCompact(checkedCompact(new WebAssembly.Instance(module).exports), "lookahead");
  const app = compactRoutes(api, formats, new GroupReadSpare(), readWire);
  return caseWorker(app, [...decoderCases, ...decoderCases.map(f => ({ ...f, label: f.label + "-warm" }))]);
}
