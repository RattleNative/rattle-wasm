import { formats } from "./format-inputs.js";
import { wireInputs, wireRows } from "./wire-inputs.js";

export const sizes = [1, 16, 256, 4096];

export function sizeInputs(contentType) {
  const source = wireRows();
  const cases = sizes.flatMap(size => {
    const rows = source.slice(0, size);
    const [json, gzip, , compact] = wireInputs(rows, 0, 4);
    return [json, json, gzip, compact].map((f, i) => ({
      rows, population: size, arm: formats[i], type: i === 3 ? contentType : f.type,
      status: 200, bytes: f.body.length, expected: f.expected.trimEnd(),
    }));
  });
  return [false, true].flatMap(warm => cases.map((input, i) => {
    const code = i + (warm ? 16 : 0);
    return { ...input, warm, label: String(code).padStart(2, "0"), expected: input.expected.padEnd(1025 + code) };
  }));
}
