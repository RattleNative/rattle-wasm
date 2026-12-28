import { runtimeInputs as groupRuntimeInputs } from "../groups/runtime-inputs.js";
import { wireInputs, compactInputs, decoderInputs } from "../groups/wire-inputs.js";
import { prefixInputs } from "../groups/prefix-inputs.js";
import { batchedInputs } from "../groups/batched-inputs.js";
import { orderedInputs } from "../groups/ordered-inputs.js";
import { phaseInputs } from "../groups/phase-inputs.js";
import { groupInputs } from "../groups/fixtures.js";
import { distributions } from "../distribution/fixtures.js";
import { variableWords } from "./text.js";

function sizeLabel(blocks) {
  return blocks === 64 ? "1MiB" : blocks * 16 + "KiB";
}

// Each four-line group is 256 bytes. One rejection fails each predicate.
export function latencyBatch(blocks) {
  const group = [
    { cached: false, status: 200, duration_ms: 7 },
    { cached: true, status: 200, duration_ms: 0 },
    { cached: false, status: 299, duration_ms: 37 },
    { cached: false, status: 500, duration_ms: 999 },
  ].map(row => JSON.stringify(row).padEnd(63) + "\n").join("");
  const groups = 64 * blocks;
  return {
    label: "stats-" + sizeLabel(blocks), path: "/http/latency", status: 200,
    body: group.repeat(groups),
    expected: JSON.stringify({
      records: groups * 4, matched: groups * 2, count: groups * 2, sum: groups * 44, min: 7, max: 37,
    }),
  };
}

export const statsInputs = [latencyBatch(1), latencyBatch(64)];

// All four rows match. Exercise the first, middle, and last member positions
// and require a full structural scan of the array of objects on the last row.
function nestedBatch(blocks) {
  const group = [
    { tags: [1, 2], cached: false, status: 200, duration_ms: 7 },
    { cached: false, meta: { id: 3 }, status: 201, duration_ms: 0 },
    { cached: false, status: 299, duration_ms: 37, tags: [1, 2] },
    { cached: false, status: 200, duration_ms: 16, x: [{ id: 4 }] },
  ].map(row => JSON.stringify(row).padEnd(63) + "\n").join("");
  const groups = 64 * blocks;
  return {
    label: blocks === 1 ? "nested-16KiB" : "nested-1MiB", path: "/http/latency", status: 200,
    body: group.repeat(groups),
    expected: JSON.stringify({
      records: groups * 4, matched: groups * 4, count: groups * 4, sum: groups * 60, min: 0, max: 37,
    }),
  };
}

export const nestedInputs = [nestedBatch(1), nestedBatch(64)];

// Use distinct response lengths so Analytics can separate the three sizes.
export const bufferInputs = [
  { ...statsInputs[0], label: "64B", body: statsInputs[0].body.slice(0, 64),
    expected: JSON.stringify({ records: 1, matched: 1, count: 1, sum: 7, min: 7, max: 7 }) },
  { ...statsInputs[0], label: "1KiB", body: statsInputs[0].body.slice(0, 1024),
    expected: JSON.stringify({ records: 16, matched: 8, count: 8, sum: 176, min: 7, max: 37 }) },
  statsInputs[0],
];

// Reproduce the 1 KiB rows in boundary.py, including its ASCII JSON escapes.
function arrayBatch(label, members) {
  const row = `{"x":[${members}],"cached":false,"status":200,"duration_ms":7}`;
  return {
    label, path: "/http/latency", status: 200,
    body: (row.padEnd(1023) + "\n").repeat(1024),
    expected: JSON.stringify({ records: 1024, matched: 1024, count: 1024, sum: 7168, min: 7, max: 7 }),
  };
}

const values = Array.from({ length: 128 }, (_, i) => -i - 0.5);
for (const [i, value] of [true, null, "a,]", [1, 2], { id: 4 }, false, "雪", 1e-10].entries()) {
  values[15 + i * 16] = value;
}
export const hybridInputs = [
  ...statsInputs, nestedInputs[1],
  arrayBatch("mixed", JSON.stringify(values).slice(1, -1).replace("雪", "\\u96ea")),
  arrayBatch("exponents", values.map((_, i) => i + "e+2").join(",")),
  arrayBatch("literals", Array(42).fill("false,true,null").join(",")),
];

export function runtimeInputs(counts = [1, 64]) {
  const fixtures = counts.map(latencyBatch);
  for (const blocks of counts) {
    const size = sizeLabel(blocks);
    const text = variableWords().repeat(blocks);
    fixtures.push({
      label: "words-" + size, path: "/words", status: 200, body: text,
      expected: JSON.stringify({
        lines: text.split("\n").length - 1, words: text.match(/x+/g).length, bytes: text.length,
      }),
    });
    // One opaque primary per group. Red, green, blue, and white round to
    // 77, 149, 29, and 255 respectively. The payload is raw RGBA bytes.
    const groups = blocks * 1024;
    const pixels = Buffer.from([255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 128, 255, 255, 255, 64]);
    fixtures.push({
      label: "rgba-" + size, path: "/rgba", status: 200, body: Buffer.alloc(groups * 16, pixels),
      expected: JSON.stringify({ pixels: groups * 4, opaque: groups, luma: groups * 510 }),
    });
  }
  return fixtures;
}

export function selectInputs(args, fallback) {
  if (args.includes("--group-generated")) return groupRuntimeInputs(true);
  if (["--group-runtime", "--group-pool", "--group-histogram", "--group-lines"].some(flag => args.includes(flag))) return groupRuntimeInputs();
  if (args.includes("--group-lookahead")) return decoderInputs();
  if (args.includes("--group-wire")) return args.includes("--compact") ? compactInputs() : wireInputs();
  if (args.includes("--group-isolated")) {
    // Distinct natural response lengths identify each case in Analytics.
    const inputs = [groupInputs(16).at(-1), ...groupInputs(256).slice(-2), groupInputs(1024).at(-1)];
    if (new Set(inputs.map(f => Buffer.byteLength(f.expected))).size !== inputs.length) {
      throw new Error("Ambiguous response sizes");
    }
    return inputs.map(f => ({ ...f, path: f.path.replace("/g", "/auto") }));
  }
  if (args.includes("--group-prefix")) return prefixInputs();
  if (args.includes("--group-batched")) return batchedInputs();
  if (args.includes("--group-ordered")) return orderedInputs();
  if (args.includes("--group-phases")) return phaseInputs();
  if (args.includes("--groups") || args.includes("--group-output") || args.includes("--group-reuse")) return groupInputs();
  if (args.includes("--distribution")) return distributions();
  if (args.includes("--bodies")) return runtimeInputs([1, 4, 64]);
  if (args.includes("--pixels") || args.includes("--transport")) return runtimeInputs().filter(input => input.path === "/rgba");
  if (["--runtime", "--fusion", "--handoff", "--adaptive"].some(flag => args.includes(flag))) return runtimeInputs();
  if (args.includes("--hybrid")) return hybridInputs;
  if (args.includes("--buffers")) return bufferInputs;
  if (args.includes("--nested")) return nestedInputs;
  if (args.includes("--stats")) return statsInputs;
  return fallback;
}
