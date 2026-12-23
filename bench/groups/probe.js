import { Hono } from "hono";
import { GroupReadSpare, groupRoutes, groupWindow, readGroupRows } from "../../examples/groups/http.js";
import { compactRoutes } from "../../examples/groups/compact.js";
import { report } from "./hono.js";
import { responseSize, steps } from "./steps.js";

export function phaseWorker(module) {
  const api = new WebAssembly.Instance(module).exports;
  const reads = new GroupReadSpare();
  const grouped = compactRoutes(api, ["g16"], reads);
  const hono = groupRoutes([["g16", report(16)]], reads);
  const base = api.__input_base.value;
  const memory = api.memory.buffer;
  const input = new Uint8Array(memory, base + 576, groupWindow);
  const slice = new Uint32Array(memory, base + 544, 4);
  const result = new Uint32Array(memory, base, 6);

  function partial(step) {
    const call = api["akashi::g16::" + step];
    const app = new Hono();
    app.post("/g16", async c => {
      let total = 0, matched = 0, sum = 0;
      const ok = await readGroupRows(c.req.raw, block => {
        if (step === "read") {
          total += block.length + block[0] + block[block.length - 1];
          return;
        }
        input.set(block);
        slice[2] = block.length;
        call(base, base + 544);
        total += result[0];
        if (step === "parsed") {
          matched += result[2];
          sum += result[4] + result[5] * 2 ** 32;
        }
      }, reads);
      if (!ok) return new Response(null, { status: 413 });
      return c.json(step === "parsed" ? { records: total, matched, sum } : { total });
    });
    return app;
  }

  const apps = new Map(steps.map(step => [step,
    step === "grouped" ? grouped : step === "hono" ? hono : partial(step)]));
  return {
    async fetch(request, env, ctx) {
      const step = new URL(request.url).searchParams.get("step");
      const app = apps.get(step);
      if (!app) return new Response(null, { status: 404 });
      const res = await app.fetch(request, env, ctx);
      if (!res.ok) return res;
      // Limit this probe to the measured responses. Whitespace is valid after JSON.
      const bytes = new Uint8Array(await res.arrayBuffer());
      const padded = new Uint8Array(responseSize(step));
      if (bytes.length > padded.length) return new Response(null, { status: 422 });
      padded.set(bytes);
      padded.fill(32, bytes.length);
      return new Response(padded, { headers: { "Content-Type": "application/json" } });
    },
  };
}
