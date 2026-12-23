import { groupInputs } from "./fixtures.js";
import { responseSize, steps } from "./steps.js";

export function phaseInputs(kib = 256) {
  const { path, body, expected } = groupInputs(kib).at(-1);
  const rows = body.trimEnd().split("\n").map(line => JSON.parse(line));
  const matches = rows.filter(r => !r.cached && r.status >= 200 && r.status <= 299);
  const sum = matches.reduce((s, r) => s + r.duration_ms, 0);
  // Each 32,192-byte window starts with an opening brace and ends with LF.
  const total = body.length + Math.ceil(body.length / 32192) * (123 + 10);
  const answers = {
    read: { total }, bridge: { total }, lines: { total: rows.length },
    parsed: { records: rows.length, matched: matches.length, sum },
  };
  return steps.map(label => ({
    path: path + "?step=" + label, label, body, status: 200,
    expected: (answers[label] ? JSON.stringify(answers[label]) : expected).padEnd(responseSize(label)),
  }));
}
