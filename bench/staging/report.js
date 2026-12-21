import { readFileSync } from "node:fs";

function percentiles(rows, key) {
  const values = rows.map(r => r[key]).sort((a, b) => a - b);
  if (values.some(n => !Number.isFinite(n))) throw new Error("Incomplete measurement");
  return [0.5, 0.95].map(p => values[Math.ceil(values.length * p) - 1]);
}

for (const path of process.argv.slice(2)) {
  const { clients, rounds, samples } = JSON.parse(readFileSync(path));
  if (samples.some(r => !r.ok || r.outcome !== "ok")) throw new Error("Unexpected response or outcome");
  const timed = samples.filter(r => r.phase === "timed");
  console.log(clients, "clients", rounds, "rounds", samples.length, "requests");
  for (const label of new Set(timed.map(r => r.label))) {
    for (const variant of ["hono", "wasm"]) {
      const rows = timed.filter(r => r.label === label && r.variant === variant);
      if (rows.length !== clients * rounds) throw new Error("Incomplete sample group");
      const avg = rows.reduce((n, r) => n + r.cpu, 0) / rows.length;
      console.log(label, variant, ...["ms", "cpu", "wall"].map(k => percentiles(rows, k).join("/")),
        "mean CPU", avg.toFixed(2), "first", rows.filter(r => r.first).length);
    }
  }
}
