import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { arms, layouts, cell } from "./shared-cases.js";
import { rotateKeys } from "./line-inputs.js";
import { wireInputs, wireRows } from "./wire-inputs.js";

export function sharedInputs() {
  const rows = wireRows(true);
  const inputs = [rows, rows.map(rotateKeys)].map(source => wireInputs(source, 0, 1)[0]);
  const expected = inputs[0].expected.trimEnd();
  assert.ok(inputs.every(f => f.expected.trimEnd() === expected && f.body.length === inputs[0].body.length));
  return [false, true].flatMap(warm => layouts.flatMap((layout, i) => arms.map(arm => {
    const code = cell(arm, layout, warm);
    return { label: String(code).padStart(2, "0"), arm, layout, warm, status: 200,
      expected: expected + " ".repeat(code + 1), body: inputs[i].body };
  })));
}

// Each block is a randomized Latin square. Within a burst, each quartet
// of lanes runs every arm once. Each lane sees every arm across four bursts.
export function schedule(clients, rounds, draw = randomInt) {
  if (![4, 8].includes(clients) || !Number.isInteger(rounds) || rounds < 1 || rounds > 3) {
    throw new Error("Invalid shared trial size");
  }
  function shuffle(items) {
    for (let i = items.length - 1; i > 0; i--) {
      const j = draw(i + 1);
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }
  const bursts = [];
  for (let round = -1; round < rounds; round++) {
    for (const group of shuffle([0, 1, 2, 3])) {
      const base = group * 4 + (round < 0 ? 16 : 0);
      const order = shuffle([0, 1, 2, 3]);
      const lanes = Array.from({ length: clients / 4 }, () => shuffle([0, 1, 2, 3])).flat();
      for (const shift of shuffle([0, 1, 2, 3]).slice(0, round < 0 ? 1 : 4)) {
        bursts.push({ round, cells: lanes.map(i => base + order[(i + shift) % 4]) });
      }
    }
  }
  return bursts;
}
