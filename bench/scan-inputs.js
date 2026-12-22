import { variableWords } from "./staging/text.js";
import { hybridInputs } from "./staging/stats.js";

// Keep equal record counts when removing the staging fixtures' padding.
export function* inputs() {
  for (const input of hybridInputs.slice(1)) {
    const body = input.body.slice(0, 16384);
    const label = input.label.replace("stats-1MiB", "flat").replace("nested-1MiB", "nested");
    yield { label, body };
    yield { label: label + " compact", body: body.replaceAll(/ +\n/g, "\n") };
  }
  yield { words: true, label: "variable words", body: variableWords() };
  for (const [label, line] of [
    ["ASCII", "one two\tthree\n"],
    ["UTF-8", "商品 42\t庫存 81\r\n"],
    ["long word", "x"],
  ]) {
    yield { words: true, label, body: line.repeat(Math.floor(16384 / Buffer.byteLength(line))) };
  }
}
