import { wireInputs, wireRows } from "./wire-inputs.js";

const orders = ["012", "021", "102", "120", "201", "210"];
export function rotateKeys(row, i) {
  const fields = Object.entries(row);
  return Object.fromEntries([...orders[i % orders.length]].map(index => fields[index]));
}

// Only the order of the three keys changes in the order comparisons.
// Each record retains the same values, byte length, and LF offset.
export function lineInputs(records = 16384, generated = false) {
  const cases = [];
  const labels = ["normal", "long", "mixed", "reversed", "padded"];
  if (generated) labels.push("rotating");
  for (const label of labels) {
    const rows = wireRows(label === "long" || label === "rotating").slice(0, records);
    const [{ expected }] = wireInputs(rows, 0, 1);
    const body = Buffer.from(rows.map((row, i) => {
      const { duration_ms, status, cached } = row;
      const reverse = label === "reversed" || (label === "mixed" && i % 8 === 0);
      const text = JSON.stringify(label === "rotating" ? rotateKeys(row, i) : reverse ? { duration_ms, status, cached } : row);
      return text.padEnd(label === "padded" ? 63 : 0) + "\n";
    }).join(""));
    cases.push({ label, expected: expected.trimEnd(), json: { body } });
  }
  return cases;
}
