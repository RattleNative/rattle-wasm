import { Hono } from "hono";
import { GroupReadSpare, groupWindow, readGroupRows } from "./http.js";

const radix = 2 ** 32;

// The Wasm result has a record count and four u64 values per group.
// A window has fewer than 32,192 rows, so the count fits in one word.
export function accumulate(words, result) {
  const records = words[0] + result[0];
  words[0] = records;
  if (records >= radix) words[1]++;
  for (let i = 2, j = 2; i < words.length; i += 9, j += 8) {
    const n = result[j];
    if (!n) continue;
    const empty = !words[i + 2] && !words[i + 3];
    if (empty || result[j + 4] < words[i + 7]) words[i + 7] = result[j + 4];
    if (empty || result[j + 6] > words[i + 8]) words[i + 8] = result[j + 6];
    const count = words[i + 2] + n;
    words[i + 2] = count;
    if (count >= radix) words[i + 3]++;
    // Two 32-bit addends and a carry fit exactly in a JS number.
    // A 64-bit row count times a u32 measurement needs up to 96 bits.
    const low = words[i + 4] + result[j + 2];
    const mid = words[i + 5] + result[j + 3] + (low >= radix ? 1 : 0);
    words[i + 4] = low;
    words[i + 5] = mid;
    if (mid >= radix) words[i + 6]++;
  }
}

function integer(low, mid, high = 0) {
  if (!high && mid < 2 ** 21) return low + mid * radix;
  return (BigInt(high) << 64n) | (BigInt(mid) << 32n) | BigInt(low);
}

export function renderGroups(words) {
  let text = `{"records":${integer(words[0], words[1])},"groups":[`;
  for (let i = 2; i < words.length; i += 9) {
    const count = integer(words[i + 2], words[i + 3]);
    const sum = integer(words[i + 4], words[i + 5], words[i + 6]);
    if (i > 2) text += ",";
    text += `{"lo":${words[i]},"hi":${words[i + 1]},"count":${count},"sum":${sum},`;
    text += `"min":${count ? words[i + 7] : null},"max":${count ? words[i + 8] : null}}`;
  }
  return text + "]}";
}

// Only use input memory for output after the final reduction. The returned
// bytes must survive the next request, including a subsequent Wasm call.
export function wasmRenderer(api) {
  const base = api.__input_base.value;
  const buffer = api.memory.buffer;
  const descriptor = new Uint32Array(buffer, base, 10);
  const scratch = new Uint32Array(buffer, base + 576, 146);
  const out = new Uint8Array(buffer, base + 1280, 2560);
  const encode = api["akashi::group_output::encode"];
  return words => {
    scratch.set(words);
    descriptor[0] = scratch.byteOffset;
    descriptor[2] = words.length;
    descriptor[4] = out.byteOffset;
    descriptor[6] = out.length;
    descriptor[1] = descriptor[3] = descriptor[5] = descriptor[7] = 0;
    encode(base + 32, base, base + 16);
    return out.slice(0, descriptor[8]);
  };
}

export function compactWorker(module, names, { reuseReads = false, onTake } = {}) {
  const reads = reuseReads ? new GroupReadSpare(onTake) : undefined;
  return compactRoutes(new WebAssembly.Instance(module).exports, names, reads);
}

// The diagnostic Worker shares this instance and spare with the partial reductions.
export function compactRoutes(api, names, reads, read = readGroupRows, bindTransport) {
  const base = api.__input_base.value;
  const buffer = api.memory.buffer;
  const result = new Uint32Array(buffer, base, 130);
  const input = new Uint8Array(buffer, base + 576, groupWindow);
  const slice = new Uint32Array(buffer, base + 544, 4);
  slice[0] = input.byteOffset;
  const render = api["akashi::group_output::encode"] ? wasmRenderer(api) : renderGroups;
  const app = new Hono();
  for (const name of names) {
    const prefix = "akashi::" + name + "::";
    const fallback = { read, aggregate: api[prefix + "aggregate"] };
    const select = bindTransport?.(name, fallback);
    api[prefix + "ranges"](base);
    const initial = new Uint32Array(2 + 9 * result[0]);
    for (let i = 2, j = 2; i < initial.length; i += 9, j += 4) {
      initial[i] = result[j];
      initial[i + 1] = result[j + 2];
    }
    // Retain at most one cleared accumulator per route. Overlapping requests
    // always own different storage until their response has been copied.
    let spare;
    app.post("/" + name, async c => {
      const { read, aggregate } = select ? select(c.req.raw) : fallback;
      const words = spare ?? new Uint32Array(initial.length);
      spare = undefined;
      words.set(initial);
      try {
        const ok = await read(c.req.raw, bytes => {
          input.set(bytes);
          slice[2] = bytes.length;
          aggregate(base, base + 544);
          accumulate(words, result);
        }, reads);
        if (!ok) return new Response(null, { status: 413 });
        return c.body(render(words), 200, { "Content-Type": "application/json" });
      } finally {
        words.fill(0);
        spare = words;
      }
    });
  }
  return app;
}
