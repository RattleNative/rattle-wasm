import { variants } from "./variants.js";
import { cases } from "../events/cases.js";

function batch(blocks) {
  const pair = [true, false].map(ok => JSON.stringify({
    ok, value: 17, source: "sensor-0123456789", zone: 4,
  }).padEnd(63) + "\n").join("");
  return {
    label: blocks === 1 ? "16KiB" : "1MiB", path: "/events", status: 200,
    body: pair.repeat(blocks * 128),
    expected: JSON.stringify({ records: blocks * 256, matched: blocks * 128, sum: blocks * 128 * 17 }),
  };
}

export const inputs = [
  ...cases.filter(c => ["invalid suffix", "return array", "invalid rows"].includes(c.label)),
  batch(1), batch(64),
];

export async function measure(endpoints, key, { rounds, clients = 4, fixtures = inputs, paced = false } = {}) {
  const started = Date.now();
  const samples = [];
  async function request(variant, input, phase, index) {
    const url = new URL(input.path, endpoints[variant]);
    url.searchParams.set("sample", index);
    const headers = { "X-Stage-Key": key };
    if (bodies) headers["X-Stage-Bytes"] = String(Buffer.byteLength(input.body));
    const start = performance.now();
    const response = await fetch(url, {
      method: "POST", body: input.body, redirect: "error",
      headers, signal: AbortSignal.timeout(paced ? 75000 : 30000),
    });
    const headersMs = phases ? +(performance.now() - start).toFixed(3) : undefined;
    const body = await response.text();
    const ms = performance.now() - start;
    const [ray, colo] = (response.headers.get("cf-ray") ?? "").split("-");
    const first = response.headers.get("X-Stage-First");
    const width = order.includes("adaptive") ? Number(response.headers.get("X-Stage-Width")) : undefined;
    const validWidth = width === undefined || (variant === "adaptive" ? [1, 2].includes(width)
      : width === (variant === "single" ? 1 : 2));
    const read = bodies ? response.headers.get("X-Stage-Read") : undefined;
    const expected = variant === "buffered" && Buffer.byteLength(input.body) <= 65536 ? "buffer" : "stream";
    const spare = variant === "reused" ? response.headers.get("X-Stage-Spare") : undefined;
    const validSpare = variant !== "reused" || spare === "miss" || (spare === "hit" && first === "0");
    const ok = validSpare && (!bodies || read === expected) && validWidth && response.status === input.status && body === input.expected && ["0", "1"].includes(first);
    samples.push({ variant, label: input.label, phase, index, ms: +ms.toFixed(3),
      status: response.status, ok, first: first === "1", ray, colo, width, read, spare, headersMs });
    if (!ok && phase !== "timed") throw new Error(`${variant} ${input.label} returned ${response.status}`);
  }

  const order = variants(endpoints);
  const isolated = order.includes("jsbins");
  if (isolated && fixtures.length !== 4) throw new Error("Expected four isolated workloads");
  const phases = order.includes("phases");
  const bodies = order.includes("buffered");
  rounds ??= isolated || bodies || order.length === 4 ? 4 : phases || order.length === 3 ? 6 : 8;
  // Each variant occupies each position equally over a complete cycle.
  const [a, b, c, d] = order;
  const schedule = isolated ? [[a, b], [b, a], [b, a], [a, b]]
    : phases ? [order] : d ? [[a, b, d, c], [b, c, a, d], [c, d, b, a], [d, a, c, b]]
    : c ? [[a, b, c], [c, b, a], [b, c, a], [a, c, b], [c, a, b], [b, a, c]]
    : [[a, b], [b, a]];
  for (const variant of order) {
    await request(variant, fixtures.find(input => input.body.length === 16384) ?? fixtures[0], "initial", 0);
    for (const [i, input] of fixtures.entries()) await request(variant, input, "warmup", i + 1);
  }
  // Interleave group counts in the four-way output trial so all sizes
  // appear at each stage of the run. Preserve earlier studies' schedules.
  for (let step = 0; step < fixtures.length * rounds; step++) {
    const round = isolated || phases || d ? Math.floor(step / fixtures.length) : step % rounds;
    // Rotate each workload through every position and ordered neighbor.
    const i = isolated ? (round + [0, 1, 3, 2][step % 4]) % 4
      : phases ? (round + [0, 1, 5, 2, 4, 3][step % 6]) % 6
      : d ? (step + round) % fixtures.length : Math.floor(step / rounds);
    const input = fixtures[i];
    for (const variant of schedule[round % schedule.length]) {
      // Space out large bursts without changing concurrency or timing
      // the pause as part of a request.
      if (paced && Buffer.byteLength(input.body) >= 1048576) {
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      await Promise.all(Array.from({ length: clients }, (_, lane) =>
        request(variant, input, "timed", fixtures.length + 1 + (i * rounds + round) * clients + lane)));
    }
  }
  return { started, ended: Date.now(), clients, rounds, ...(paced ? { paced } : {}), samples };
}
