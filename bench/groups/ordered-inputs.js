import { groupInputs } from "./fixtures.js";
import { cases } from "./ordered-cases.js";

export function orderedInputs(kib = 256) {
  const { body, expected } = groupInputs(kib).at(-1);
  const rows = body.trimEnd().split("\n").map(line => JSON.parse(line));
  function encode(make) {
    return rows.map(row => JSON.stringify(make(row)).padEnd(63) + "\n").join("");
  }
  const data = {
    declared: body,
    reversed: encode(({ cached, status, duration_ms }) => ({ duration_ms, status, cached })),
    extra: encode(row => ({ ...row, v: 1 })),
  };
  return cases.map(({ name, layout, label }, i) => ({
    path: "/" + name + "?case=" + label, label, body: data[layout], status: 200,
    expected: expected.padEnd(1024 + i),
  }));
}
