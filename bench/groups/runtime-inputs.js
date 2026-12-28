import { rotateKeys } from "./line-inputs.js";
import { wireInputs, wireRows } from "./wire-inputs.js";

// Natural response lengths distinguish the two timed cases from warm-ups
// without a second Response, a body readback, or benchmark padding.
export function runtimeInputs(generated = false) {
  const cases = [];
  for (const long of [false, true]) {
    const rows = wireRows(long);
    for (const warm of [false, true]) {
      const source = warm ? rows.map((r, i) => i % 2 ? { ...r, status: 500 } : r) : rows;
      const json = wireInputs(generated && long ? source.map(rotateKeys) : source, 0, 1)[0];
      const compact = wireInputs(source, 3, 1)[0];
      const label = (long ? "long" : "normal") + (warm ? "-warm" : "");
      const expected = json.expected.trimEnd();
      const fixture = (input, path) => ({ ...input, path, label, expected });
      cases.push({ label, expected, status: 200, json: fixture(json, "/events"),
        js: fixture(compact, "/events"), wasm: fixture(compact, "/lookahead"),
        histogram: fixture(compact, "/histogram") });
    }
  }
  if (new Set(cases.map(c => c.expected.length)).size !== cases.length) throw new Error("Ambiguous runtime inputs");
  return cases;
}
