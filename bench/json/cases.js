// Both the kernel benchmark and the HTTP client consume these exact inputs.
function document(label, body, valid = true) {
  return { label, body, path: "/valid-json", expected: valid ? "valid" : "invalid", status: valid ? 200 : 400 };
}

function batch(label, line, invalid = 0, firstInvalid = 0) {
  const body = Array.from({ length: 256 }, (_, i) => line(i) + "\n").join("");
  const expected = JSON.stringify({ records: 256, valid: 256 - invalid, firstInvalid });
  return { label, body, path: "/batch", expected, status: 200 };
}

const numbers = "[" + "1,".repeat(2047) + "1";
const event = i => JSON.stringify({ id: i, ok: i % 3 !== 0, tag: "sensor-" + (i % 7) });
const readings = Array.from({ length: 768 }, (_, i) => (i * 1789) % 20001 - 10000);
const scientific = Array.from({ length: 384 }, (_, i) => ((i - 192) / 17).toExponential(4));
const sensors = Array.from({ length: 32 }, (_, i) => ({
  name: 'meter "' + i + '"', ok: i % 2 === 0, samples: readings.slice(i, i + 12),
}));
const message = JSON.stringify({ text: '雪 ["test"]\n'.repeat(192), id: 123 });
export const cases = [
  document("small object", event(1)),
  document("numeric array", numbers + "]"),
  document("late syntax error", numbers + ",]", false),
  document("long string", JSON.stringify("x".repeat(16382))),
  document("signed readings", JSON.stringify(readings)),
  document("scientific notation", "[" + scientific.join(",") + "]"),
  document("spaced readings", "[" + readings.join(", ") + "]"),
  document("nested readings", JSON.stringify([readings])),
  document("late escape", JSON.stringify("x".repeat(16380) + "\n")),
  document("sensor objects", JSON.stringify(sensors)),
  document("pretty sensor objects", JSON.stringify(sensors, null, 2)),
  document("escaped UTF-8", message),
  document("mismatched close", message.slice(0, -1) + "]", false),
  batch("reading arrays", i => JSON.stringify(readings.slice(i, i + 16))),
  batch("string IDs", i => JSON.stringify("user-" + (1000 + i))),
  batch("events", event),
  // Keep the same byte count and force each failed parse to reach the last byte.
  ...[1, 4, 8, 16, 32].map(invalid => {
    const interval = 256 / invalid;
    return batch("events, " + invalid + " invalid", i => {
      const row = event(i);
      return (i + 1) % interval === 0 ? row.slice(0, -1) + "]" : row;
    }, invalid, interval);
  }),
];
