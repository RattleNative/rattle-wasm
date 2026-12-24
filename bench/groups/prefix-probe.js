import { GroupReadSpare, groupRoutes } from "../../examples/groups/http.js";
import { compactRoutes } from "../../examples/groups/compact.js";
import { report } from "./hono.js";
import { caseWorker } from "./ordered-probe.js";
import { prefixCases, prefixSizes } from "./prefix-inputs.js";

export function prefixWorker(module) {
  const reads = new GroupReadSpare();
  const names = prefixSizes.flatMap(n => ["direct" + n, "auto" + n]);
  const app = compactRoutes(new WebAssembly.Instance(module).exports, names, reads);
  const js = groupRoutes(prefixSizes.map(n => ["hono" + n, report(n, true)]), reads);
  app.route("/", js);
  return caseWorker(app, prefixCases);
}
