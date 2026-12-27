import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { modes } from "../staging/upload.js";
import { durations, names, pairs, validate } from "./upload-stats.js";

const runs = ["a4", "b8", "c8", "d4"].map(tag =>
  JSON.parse(readFileSync(new URL("../results/group-upload-" + tag + ".json", import.meta.url))));
assert.deepEqual(runs.map(r => r.clients), [4, 8, 8, 4]);
runs.forEach(validate);
const row = (...cells) => console.log("| " + cells.join(" | ") + " |");
const clients = [4, 8];
const sample = (n, mode) => pairs(runs.filter(r => r.clients === n), mode);
const rank = (values, p = 0.5) => values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1];
const p50 = (rows, field) => rank(rows.map(s => durations(s)[field]));

for (const n of clients) {
  for (const mode of modes) {
    const groups = sample(n, mode);
    for (const [i, name] of names.entries()) {
      const rows = groups.flatMap(group => group[i]);
      const times = ["ready", "write", "wait", "drain", "wall", "total"].map(key => p50(rows, key).toFixed(2));
      row(n, mode, name, rows.filter(s => s.reused).length + "/" + rows.length, ...times,
        rank(rows.map(s => s.ms), 0.95).toFixed(2));
    }
  }
}

// Means preserve the additive relationship between the four deltas and
// the total. Whole-millisecond Worker wall times can overlap these phases.
console.log();
for (const n of clients) {
  for (const mode of modes) {
    const groups = sample(n, mode);
    const delta = (a, b, key) => durations(b)[key] - durations(a)[key];
    const change = key => groups.reduce((sum, [a, b]) =>
      sum + a.reduce((v, s, i) => v + delta(s, b[i], key), 0), 0) / (groups.length * n);
    const wins = groups.filter(([a, b]) => p50(b, "total") < p50(a, "total")).length;
    row(n, mode, ...["ready", "write", "wait", "drain", "total", "wall"].map(k => change(k).toFixed(2)),
      wins + "/" + groups.length);
  }
}

console.log();
for (const n of clients) {
  for (const mode of modes) {
    const groups = sample(n, mode);
    const columns = names.flatMap((_, i) => [0, 1].map(position =>
      p50(groups.flatMap(g => g[i]).filter(s => s.position === position), "total").toFixed(1)));
    row(n, mode, ...columns);
  }
}

// Show individual Fetch runs so a reversal remains visible after pooling.
console.log();
for (const [i, run] of runs.entries()) {
  const groups = pairs([run], "fetch");
  const values = names.flatMap((_, j) => {
    const rows = groups.flatMap(g => g[j]);
    return ["write", "wall", "total"].map(k => p50(rows, k).toFixed(1));
  });
  row(i + 1, run.clients, ...values);
}

console.log();
for (const [i, run] of runs.entries()) {
  const values = names.flatMap(name => ["pooled", "chunks"].map(mode => {
    const ms = run.samples.filter(s => s.phase === "timed" && s.variant === name && s.mode === mode).map(s => s.ms);
    return rank(ms, 0.95).toFixed(1);
  }));
  row(i + 1, run.clients, ...values);
}
