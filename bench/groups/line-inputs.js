import { wireInputs, wireRows } from "./wire-inputs.js";

// Only the order of the three keys changes in the two fallback cases.
// Each record retains the same values, byte length, and LF offset.
export function lineInputs(records = 16384) {
  const cases = [];
  for (const label of ["normal", "long", "mixed", "reversed", "padded"]) {
    const rows = wireRows(label === "long").slice(0, records);
    const [{ expected }] = wireInputs(rows, 0, 1);
    const body = Buffer.from(rows.map((row, i) => {
      const { duration_ms, status, cached } = row;
      const reverse = label === "reversed" || (label === "mixed" && i % 8 === 0);
      const text = JSON.stringify(reverse ? { duration_ms, status, cached } : row);
      return text.padEnd(label === "padded" ? 63 : 0) + "\n";
    }).join(""));
    cases.push({ label, expected: expected.trimEnd(), json: { body } });
  }
  return cases;
}
