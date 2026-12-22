import module from "../../build/groups-output.wasm";
import { compactWorker } from "../../examples/groups/compact.js";
import { sizes } from "./limits.js";

// Each body carries its own observation through asynchronous reads.
const decisions = new WeakMap();
const app = compactWorker(module, sizes.map(n => "g" + n), {
  reuseReads: true,
  onTake(body, hit) { decisions.set(body, hit ? "hit" : "miss"); },
});

export default {
  async fetch(request, env, ctx) {
    const body = request.body;
    const response = await app.fetch(request, env, ctx);
    response.headers.set("X-Stage-Spare", decisions.get(body) ?? "bypass");
    return response;
  },
};
