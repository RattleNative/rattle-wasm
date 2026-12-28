import { groupRoutes, GroupReadSpare } from "../../examples/groups/http.js";
import { transportWorker } from "../../examples/groups/transport.js";
import { report } from "./js-report.js";

// The three Wasm arms go through the same content negotiation as the example.
export function sizeWorker(module) {
  const js = groupRoutes([["latency", report(16, true)]], new GroupReadSpare());
  const worker = transportWorker(module, ["latency", "quality"]);
  return paddedWorker([js, worker, worker, worker]);
}

// Each isolated deployment only receives requests for its assigned arm.
export function isolatedSizeWorker(module, arm) {
  const app = arm === 0 ? groupRoutes([["latency", report(16, true)]], new GroupReadSpare())
    : transportWorker(module, ["latency", "quality"], { maxExpandedBytes: 2 * 1024 * 1024 });
  return paddedWorker({ [arm]: app });
}

export function paddedWorker(apps) {
  return {
    async fetch(request, env, ctx) {
      const key = new URL(request.url).searchParams.get("cell");
      if (!/^\d{2}$/.test(key) || Number(key) >= 32) return new Response(null, { status: 404 });
      const app = apps[Number(key) % 4];
      if (!app) return new Response(null, { status: 404 });
      const res = await app.fetch(request, env, ctx);
      if (!res.ok) return res;
      const bytes = new Uint8Array(await res.arrayBuffer());
      const padded = new Uint8Array(1025 + Number(key));
      padded.set(bytes);
      padded.fill(32, bytes.length);
      return new Response(padded, { headers: { "Content-Type": "application/json", "X-Stage-Cell": key } });
    },
  };
}
