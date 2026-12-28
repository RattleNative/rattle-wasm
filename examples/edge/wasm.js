import { HTTPException } from "hono/http-exception";
import { groupWindow } from "../groups/http.js";
import { edgeRoutes } from "./routes.js";

export function edgeWorker(module, { vector: enabled = true } = {}) {
  const api = new WebAssembly.Instance(module).exports;
  const vector = enabled && api["akashi::analytics::vector::reduce"];
  const base = api.__input_base.value;
  const memory = api.memory.buffer;
  const words = new Uint32Array(memory, base, 132);
  const args = new Uint32Array(memory, base + 528, 8);
  const input = new Uint8Array(memory, base + 576, groupWindow);
  args[4] = input.byteOffset;
  // Only synchronous work can borrow the Wasm page. The 1 MiB body bound
  // keeps even a full stream of u32 measurements within exact JS integers.
  return edgeRoutes((name, compact, tenant, bytes, totals) => {
    args[0] = Number(compact);
    args[1] = tenant;
    args[6] = bytes.length;
    input.set(bytes);
    const process = vector && name === "analytics" ? vector : api["akashi::" + name + "::process"];
    process(base, base + 544, base + 528, base + 532);
    if (words[1]) throw new HTTPException(400);
    totals[0] += words[0];
    if (name === "webhook") {
      for (let i = 0; i < words[2]; i++) totals[2 + totals[1]++] = words[4 + i * 2];
    } else {
      const end = name === "gateway" ? 3 : 34;
      for (let i = 1; i < end; i++) totals[i] += words[2*i] + words[2*i+1] * 2 ** 32;
    }
  });
}
