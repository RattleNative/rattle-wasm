import { groupInputs } from "./fixtures.js";
import { cases } from "./batched-cases.js";

export function batchedInputs(kib = 256) {
  const { body, expected } = groupInputs(kib).at(-1);
  // Keep record count and total bytes fixed. Alternate short and long
  // lines, reverse every fifth row, and add a member to every thirteenth.
  const mixed = body.trimEnd().split("\n").map((line, i) => {
    const { cached, status, duration_ms } = JSON.parse(line);
    const row = i % 5 ? { cached, status, duration_ms } : { duration_ms, status, cached };
    if (!(i % 13)) row.v = 1;
    return JSON.stringify(row).padEnd(i % 2 ? 71 : 55) + "\n";
  }).join("");
  if (mixed.length !== body.length) throw new Error("Mixed layout changed the upload size");
  return cases.map(({ name, layout, label }, i) => ({
    path: "/" + name + "?case=" + label, label, body: layout === "mixed" ? mixed : body,
    status: 200, expected: expected.padEnd(1024 + i),
  }));
}
