// Time the producer separately so network timing always uses prebuilt bodies.
import assert from "node:assert/strict";
import { encodeRows, wireInputs, wireRows } from "./wire-inputs.js";

const rows = wireRows();
const fixtures = wireInputs(rows);
const samples = [];
const batch = 16;
const orders = [[0, 1, 2], [0, 2, 1], [1, 2, 0], [2, 1, 0], [2, 0, 1], [1, 0, 2]];
for (let round = -12; round < 60; round++) {
  for (const index of orders[(round + 12) % orders.length]) {
    const { label, body } = fixtures[index];
    const before = process.threadCpuUsage();
    const start = performance.now();
    let encoded;
    for (let i = 0; i < batch; i++) encoded = encodeRows(rows, label);
    const elapsed = performance.now() - start;
    const { user, system } = process.threadCpuUsage(before);
    assert.ok(body.equals(encoded));
    if (round >= 0) samples.push({ round, label, bytes: body.length, cpuUs: (user + system) / batch,
      wallUs: Math.round(elapsed * 1000) / batch });
  }
}
const { version, platform, arch, versions: { zlib } } = process;
console.log(JSON.stringify({ version, platform, arch, zlib, records: rows.length, batch, samples }));
