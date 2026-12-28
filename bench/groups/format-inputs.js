import { rotateKeys } from "./line-inputs.js";
import { encodeRows, wireInputs, wireRows } from "./wire-inputs.js";
import { largeNames as formats } from "../staging/variants.js";

export { formats };
export const populations = ["normal", "normal-rotating", "long", "long-rotating"];

export function formatInputs() {
  const cases = populations.flatMap((population, group) => {
    const source = wireRows(group >= 2);
    const rows = group % 2 ? source.map(rotateKeys) : source;
    const [json, gzip, , compact] = wireInputs(rows, 0, 4);
    return [json, json, gzip, compact].map((f, i) => ({
      arm: formats[i], population, rows, type: f.type, status: 200,
      bytes: f.body.length, decoded: i === 3 ? compact.body.length : json.body.length,
      expected: f.expected.trimEnd(),
    }));
  });
  return [false, true].flatMap(warm => cases.map((input, i) => {
    const code = i + (warm ? 16 : 0);
    return { ...input, warm, label: String(code).padStart(2, "0"), expected: input.expected.padEnd(1025 + code) };
  }));
}

export function produce({ rows, arm }) {
  return encodeRows(rows, arm === "jsrows" ? "jsonl" : arm);
}
