import { hybridInputs } from "./staging/stats.js";

// Keep equal record counts when removing the staging fixtures' padding.
export function* inputs() {
  for (const input of hybridInputs.slice(1)) {
    const body = input.body.slice(0, 16384);
    const label = input.label.replace("stats-1MiB", "flat").replace("nested-1MiB", "nested");
    yield { label, body };
    yield { label: label + " compact", body: body.replaceAll(/ +\n/g, "\n") };
  }
  // Vary word lengths and separator positions without relying on a host RNG.
  let state = 12345;
  let varied = "";
  while (varied.length < 16384) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    varied += "x".repeat(1 + (state >>> 28)) + " \n\t "[(state >>> 24) & 3];
  }
  yield { words: true, label: "variable words", body: varied.slice(0, 16384) };
  for (const [label, line] of [
    ["ASCII", "one two\tthree\n"],
    ["UTF-8", "商品 42\t庫存 81\r\n"],
    ["long word", "x"],
  ]) {
    yield { words: true, label, body: line.repeat(Math.floor(16384 / Buffer.byteLength(line))) };
  }
}
