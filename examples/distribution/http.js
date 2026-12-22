import { Hono } from "hono";
import { bodyLimit } from "../events/binding.js";
import { readWindows } from "../../worker/windows.js";

const byteWindow = 32768 - 128;

// The report writes the summary first and the four bins immediately after
// it. In the two-pass control a second export replaces just the summary.
export function distributionWorker(module) {
  const api = new WebAssembly.Instance(module).exports;
  const base = api.__input_base.value;
  const view = new DataView(api.memory.buffer, base);
  const input = new Uint8Array(view.buffer, base + 128);
  view.setBigUint64(96, BigInt(input.byteOffset), true);
  view.setBigUint64(104, 0n, true);

  function bind(name, summary, fields) {
    const report = api["akashi::" + name + "::distribution::report"];
    return bytes => {
      input.set(bytes);
      view.setUint32(104, bytes.length, true);
      report(base, base + 96);
      if (summary) summary(base, base + 96);
      // Only the latency sum can exceed 32 bits within a window.
      const result = [];
      for (let i = 0; i < fields + 4; i++) result.push(view.getUint32(i * 8, true));
      if (name === "latency") result[2] = Number(view.getBigUint64(16, true));
      return result;
    };
  }

  return distributionRoutes(bind("latency", api["akashi::latency::aggregate"], 5),
    bind("rgba", api["akashi::rgba::summary"], 3));
}

// Request-local totals survive asynchronous reads. Each kernel returns
// owned values before another request can overwrite the shared page.
export function distributionRoutes(latency, rgba) {
  const app = new Hono();
  function handler(json, run) {
    return async c => {
      const request = c.req.raw;
      let total = 0;
      let matched = 0;
      let sum = 0n;
      let min = null;
      let max = null;
      const bins = [0, 0, 0, 0];
      function add(bytes) {
        const part = run(bytes);
        total += part[0];
        matched += part[1];
        sum += BigInt(part[2]);
        if (json && part[1]) {
          if (min === null || part[3] < min) min = part[3];
          if (max === null || part[4] > max) max = part[4];
        }
        for (let i = 0; i < 4; i++) bins[i] += part[(json ? 5 : 3) + i];
      }
      const tail = await readWindows(request.body, json ? bodyLimit + 1 : byteWindow, block => {
        if (!json) {
          add(block);
          return block.length;
        }
        const consumed = block.lastIndexOf(10) + 1;
        if (consumed) add(block.subarray(0, consumed));
        return consumed;
      }, { windowsPerRead: 4, lengthHint: request.headers.get("Content-Length") });
      if (!tail) return new Response(null, { status: 413 });
      if (!json && tail.length % 4) return new Response(null, { status: 400 });
      if (tail.length) add(tail);
      const result = json
        ? `{"records":${total},"matched":${matched},"sum":${sum},"min":${min},"max":${max},"bins":[${bins}]}`
        : `{"pixels":${total},"opaque":${matched},"luma":${sum},"bins":[${bins}]}`;
      return c.body(result, 200, { "Content-Type": "application/json" });
    };
  }
  app.post("/latency", handler(true, latency));
  app.post("/rgba", handler(false, rgba));
  return app;
}
