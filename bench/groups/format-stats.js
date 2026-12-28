import assert from "node:assert/strict";
import { groupWindow } from "../../examples/groups/http.js";
import { blockGaps, median, validateBursts } from "./shared-stats.js";

export function validateFormats(run, inputs, variant = "formats") {
  const isolated = variant === "large" || variant === "edge";
  if (isolated) {
    for (let lane = 0; lane < run.clients; lane++) {
      const warm = run.samples.filter(s => s.round < 0 && s.lane === lane);
      assert.equal(new Set(warm.map(s => s.variant)).size, 4);
    }
  }
  const expected = isolated ? cell => inputs[cell].arm : variant;
  return validateBursts(run, expected, s => {
    const input = inputs[s.cell];
    assert.equal(s.bytes, input.bytes);
    assert.ok(Number.isFinite(s.encodedMs) && s.encodedMs >= 0 && s.encodedMs <= s.readyMs);
    assert.ok(Number.isSafeInteger(s.producerUs) && s.producerUs >= 0);
    assert.ok(typeof s.first === "boolean" && typeof s.reused === "boolean");
    if (variant === "sizes" || variant === "edgepool" || isolated) return;
    assert.equal(s.windows, Math.ceil(input.decoded / groupWindow));
    if (input.arm === "gzip") assert.equal(s.spare, "sized");
    else if (input.arm === "compact") assert.ok(["hit", "miss", "sized"].includes(s.spare));
    else assert.ok(["hit", "miss"].includes(s.spare));
  });
}

// A complete rotation includes each producer thread once per format.
// Pair before summarizing, including the time spent producing the body.
export function pairedTimes(bursts, treatment, control) {
  assert.equal(treatment & ~3, control & ~3);
  const gaps = bursts.filter(b => b.group === (control & ~3)).map(({ samples }) => {
    const cost = id => median(samples.filter(s => s.cell === id).map(s => s.ms));
    return cost(treatment) - cost(control);
  });
  const blocks = blockGaps(gaps);
  return { medianMs: median(blocks), wins: blocks.filter(n => n < 0).length, count: blocks.length };
}
