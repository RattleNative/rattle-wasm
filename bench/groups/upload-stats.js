import assert from "node:assert/strict";
import { modes } from "../staging/upload.js";

export const names = ["jsbins", "wasmbins"];

export function validate(run) {
  const { clients, rounds, samples } = run;
  assert.ok([4, 8].includes(clients));
  assert.equal(rounds, 4);
  assert.equal(samples.length, (4 + rounds * modes.length * names.length) * clients);
  const lanes = new Set();
  for (const [i, s] of samples.entries()) {
    assert.equal(s.index, i);
    assert.ok(s.ok && s.status === 200 && s.outcome === "ok");
    assert.ok(names.includes(s.variant) && modes.includes(s.mode));
    assert.ok(Number.isInteger(s.lane) && s.lane >= 0 && s.lane < clients);
    assert.ok([s.readyMs, s.sentMs, s.headersMs, s.ms, s.wall, s.cpu].every(n => Number.isFinite(n) && n >= 0));
    assert.ok(s.readyMs <= s.sentMs && s.sentMs <= s.headersMs && s.headersMs <= s.ms);
    assert.equal(typeof s.reused, "boolean");
    if (s.mode === "fresh") assert.ok(!s.reused);
    if (i < 4 * clients) {
      assert.equal(s.phase, "warmup");
      assert.equal(s.label, "16-groups-16KiB");
      assert.equal(s.round, -1);
      assert.equal(s.position, -1);
      assert.ok(["fetch", "pooled"].includes(s.mode));
    } else {
      assert.equal(s.phase, "timed");
      assert.equal(s.label, "16-groups-1MiB");
      const burst = Math.floor(i / clients) - 4;
      assert.equal(s.round, Math.floor(burst / 8));
      assert.equal(s.position, burst % 2);
      assert.equal(s.variant, names[s.position ^ Number(s.round === 1 || s.round === 2)]);
      assert.equal(s.mode, modes[(s.round + [0, 1, 3, 2][Math.floor(burst / 2) % 4]) % 4]);
    }
    lanes.add([s.round, s.mode, s.variant, s.lane].join("/"));
  }
  assert.equal(lanes.size, samples.length);
}

export function durations(s) {
  return {
    ready: s.readyMs, write: s.sentMs - s.readyMs, wait: s.headersMs - s.sentMs,
    drain: s.ms - s.headersMs, total: s.ms, wall: s.wall,
  };
}

// Compare bursts rather than assuming a lane on one origin corresponds
// to the same connection or network conditions on the other.
export function pairs(runs, mode) {
  return runs.flatMap(({ samples, rounds }) => Array.from({ length: rounds }, (_, round) =>
    names.map(name => samples.filter(s => s.mode === mode && s.round === round && s.variant === name))));
}
