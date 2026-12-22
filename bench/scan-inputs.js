import { variableWords } from "./staging/text.js";
import { hybridInputs } from "./staging/stats.js";

// Keep equal record counts when removing the staging fixtures' padding.
export function* inputs(numeric = false) {
  for (const input of hybridInputs.slice(1)) {
    const body = input.body.slice(0, 16384);
    const label = input.label.replace("stats-1MiB", "flat").replace("nested-1MiB", "nested");
    yield { label, body };
    yield { label: label + " compact", body: body.replaceAll(/ +\n/g, "\n") };
  }
  if (numeric) return yield* numericInputs();
  yield { words: true, label: "variable words", body: variableWords() };
  for (const [label, line] of [
    ["ASCII", "one two\tthree\n"],
    ["UTF-8", "商品 42\t庫存 81\r\n"],
    ["long word", "x"],
  ]) {
    yield { words: true, label, body: line.repeat(Math.floor(16384 / Buffer.byteLength(line))) };
  }
}

// Keep whole, unpadded records in a single binding call. Move one literal
// through the same list to expose how much validated input gets replayed.
function* numericInputs() {
  const integers = Array.from({ length: 1024 }, (_, i) => i);
  const small = integers.slice(0, 128);
  const exponents = Array(750).fill("1e+2");
  const cases = [
    ["integers", small.join(",")],
    ["negative", small.map(i => -i - 1).join(",")],
    ["decimals", small.map(i => i + 0.5).join(",")],
    ["signed decimals", small.map(i => -i - 0.5).join(",")],
    ["spaces", small.join(", ")],
    ["alternating", Array(64).fill("7,true").join(",")],
    ["short late literal", [...small, false].join(",")],
    ["long integers", integers.join(",")],
    ["late literal", [...integers, false].join(",")],
    ["late decimal", [...integers, 2.5].join(",")],
    ["late object", [...integers, "{}"].join(",")],
    ["spaced then literal", "10,  ".repeat(750) + "false"],
    ["long exponents", exponents.join(",")],
  ];
  for (const [position, index] of [["early", 0], ["middle", 375], ["late", 750]]) {
    cases.push(["exponents " + position, exponents.toSpliced(index, 0, "false").join(",")]);
  }
  for (const [label, members] of cases) {
    const line = '{"x":[' + members + '],"cached":false,"status":200,"duration_ms":7}\n';
    yield { label, body: line.repeat(Math.floor(16384 / Buffer.byteLength(line))) };
  }
}
