import assert from "node:assert/strict";
import { durations } from "./upload-stats.js";

export function median(values) {
  assert.ok(values.length && values.every(Number.isFinite));
  const a = values.toSorted((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
}

// Factorial contrasts average the effect with and without the other treatment.
// Inputs are microseconds per request for base, extra copies, calls, and both.
export function effects([base, copy, call, both]) {
  return [(copy - base + both - call) / 2, (call - base + both - copy) / 2, both - copy - call + base];
}

// Each timed burst contains one or two copies of the same four treatments.
// Check the original schedule from the observations before pairing by burst.
export function validateShared(run) {
  return validateBursts(run, "shared", s => {
    assert.equal(s.windows, 26);
    assert.ok(["hit", "miss"].includes(s.spare));
  });
}

export function validateBursts({ clients, rounds, samples }, variant, check) {
  assert.ok([4, 8].includes(clients));
  assert.equal(rounds, 3);
  assert.equal(samples.length, 52 * clients);
  const seen = new Map();
  const bursts = [];
  for (let start = 0; start < samples.length; start += clients) {
    const burst = samples.slice(start, start + clients);
    const index = start / clients;
    const round = Math.floor((index - 4) / 16);
    const group = burst[0].cell & ~3;
    assert.ok(group >= (round < 0 ? 16 : 0) && group < (round < 0 ? 32 : 16));
    for (const [lane, s] of burst.entries()) {
      assert.equal(s.index, start + lane);
      assert.equal(s.round, round);
      assert.equal(s.lane, lane);
      assert.ok(Number.isInteger(s.cell) && (s.cell & ~3) === group && s.cell >= 0 && s.cell < 32);
      assert.ok(s.ok && s.status === 200 && s.outcome === "ok" && s.variant === (typeof variant === "function" ? variant(s.cell) : variant));
      check(s);
      assert.ok([s.cpu, ...Object.values(durations(s))].every(n => Number.isFinite(n) && n >= 0));
      const key = round < 0 ? "warm" : round + "/" + lane;
      if (!seen.has(key)) seen.set(key, new Set());
      seen.get(key).add(s.cell);
    }
    for (let j = 0; j < clients; j += 4) {
      assert.equal(new Set(burst.slice(j, j + 4).map(s => s.cell)).size, 4);
    }
    if (round < 0) continue;
    if (index % 4) assert.equal(group, bursts.at(-1).group);
    bursts.push({ group, samples: burst });
  }
  for (const cells of seen.values()) assert.equal(cells.size, 16);
  return bursts;
}

// Average across a whole Latin square so every socket contributes once
// to each treatment. Preserve the sign of generated minus control.
export function blockGaps(gaps) {
  assert.equal(gaps.length % 4, 0);
  const blocks = [];
  for (let i = 0; i < gaps.length; i += 4) {
    blocks.push((gaps[i] + gaps[i + 1] + gaps[i + 2] + gaps[i + 3]) / 4);
  }
  return blocks;
}
