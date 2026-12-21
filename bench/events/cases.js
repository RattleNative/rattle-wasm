// All selected values use JSON.stringify spelling and all readings are
// canonical u32 tokens. Both JS controls can produce identical response bytes.
function field(label, body, value, status = 200) {
  return { label, body, path: "/field?key=id", status, expected: status === 200 ? JSON.stringify(value) : "" };
}

function batch(label, records, include, payload, bad = () => false) {
  let body = "";
  let matched = 0;
  let sum = 0;
  for (let i = 0; i < records; i++) {
    const value = i * 149 + 1;
    const ok = include(i);
    const row = JSON.stringify({ ok, value, ...payload(i) });
    body += (bad(i) ? row.slice(0, -1) + "]" : row) + "\n";
    if (ok && !bad(i)) {
      matched++;
      sum += value;
    }
  }
  const expected = JSON.stringify({ records, matched, sum });
  return { label, body, path: "/events", expected, status: 200 };
}

const samples = Array.from({ length: 2048 }, (_, i) => i * 19 % 2001 - 1000);
const tag = i => ({ tag: "meter-" + (i % 7), seq: i });
const half = i => i % 2 === 0;
const sensor = i => ({ items: samples.slice(i, i + 64), source: { name: "meter-" + i } });
const large = JSON.stringify({ id: 42, samples });
export const cases = [
  field("small object", '{"id":42,"type":"meter"}', 42),
  field("first key", large, 42),
  field("last key", JSON.stringify({ samples, id: 42 }), 42),
  field("missing key", JSON.stringify({ samples, other: { id: 42 } }), null, 404),
  field("invalid suffix", large.slice(0, -1) + "]", null, 400),
  field("return array", JSON.stringify({ id: samples }), samples),
  field("escaped key", '{"data":' + JSON.stringify('雪"\\'.repeat(256)) + ',"\\u0069d":"found"}', "found"),
  batch("short rows", 512, half, () => ({})),
  batch("no matches", 256, () => false, tag),
  batch("half match", 256, half, tag),
  batch("all match", 256, () => true, tag),
  batch("invalid rows", 256, half, tag, i => i % 8 === 0),
  batch("nested readings", 80, half, sensor),
];
