import { groupRoutes, groupWindow, GroupReadSpare, readGroupRows } from "../../examples/groups/http.js";
import { compactRoutes } from "../../examples/groups/compact.js";
import { report } from "./js-report.js";
import { bindLines } from "./runtime.js";
import { arms, layouts, copies, calls } from "./shared-cases.js";

// All routes share one instance, one cleared spare, and the same body reader.
// Access Wasm memory only inside the synchronous reduction of one window.
export function sharedWorker(module) {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const input = new Uint8Array(api.memory.buffer, base + 576, groupWindow);
  const touch = api["akashi::touch::touch"];
  const result = new Uint32Array(api.memory.buffer, base, 1);
  const stats = new WeakMap();
  const spare = new GroupReadSpare((body, hit) => { stats.get(body).spare = hit ? "hit" : "miss"; });

  const apps = arms.map((arm, index) => {
    const writes = arm === "copy" || arm === "both" ? copies : 0;
    const repeats = arm === "call" || arm === "both" ? calls : 0;
    function read(request, consume) {
      const state = stats.get(request.body);
      return readGroupRows(request, bytes => {
        state.windows++;
        state.bytes += bytes.length;
        // The binding still performs its normal final copy.
        for (let i = 0; i < writes; i++) input.set(bytes);
        consume(bytes);
      }, spare);
    }
    if (!index) return groupRoutes([["events", report(16, true)]], spare, read);
    const bound = bindLines(api, index < 4 ? arm : "generated");
    const aggregate = bound["akashi::events::aggregate"];
    bound["akashi::events::aggregate"] = (out, slice) => {
      // Touch reads the actual slice after the binding has copied it.
      // Verify the return value before aggregate overwrites the same words.
      let sum = 0;
      for (let i = 0; i < repeats; i++) {
        touch(out, slice);
        sum += result[0];
      }
      if (repeats && sum !== repeats * result[0]) throw new Error("Inconsistent bridge result");
      aggregate(out, slice);
    };
    return compactRoutes(bound, ["events"], spare, read);
  });

  return cellWorker(apps, stats);
}

// A fixed padding base separates responses even when distributions differ.
export function cellWorker(apps, stats, paddingBase = 0) {
  return {
    async fetch(request, env, ctx) {
      const key = new URL(request.url).searchParams.get("cell");
      if (!/^\d{2}$/.test(key) || Number(key) >= 2 * arms.length * layouts.length || !request.body) {
        return new Response(null, { status: 404 });
      }
      const state = { windows: 0, bytes: 0, spare: "sized" };
      stats.set(request.body, state);
      const res = await apps[Number(key) % apps.length].fetch(request, env, ctx);
      if (!res.ok) return res;
      // Analytics has no request ID. Pad only this benchmark's response.
      const bytes = new Uint8Array(await res.arrayBuffer());
      const padded = new Uint8Array((paddingBase || bytes.length) + Number(key) + 1);
      padded.set(bytes);
      padded.fill(32, bytes.length);
      return new Response(padded, { headers: {
        "Content-Type": "application/json", "X-Stage-Cell": key, "X-Stage-Spare": state.spare,
        "X-Stage-Windows": String(state.windows), "X-Stage-Bytes": String(state.bytes),
      } });
    },
  };
}
