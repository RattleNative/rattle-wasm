import { decoderCases } from "./lookahead-probe.js";
import { gzipSync } from "node:zlib";
import { ranges } from "./limits.js";
import { wireCases } from "./wire.js";

export function wireRows(long = false, length = 16384) {
  let seed = 0x52617474;
  function random(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed * n / 2 ** 32);
  }
  return Array.from({ length }, () => ({
    cached: random(10) === 0,
    status: (random(7) ? 200 : 500) + random(100),
    duration_ms: random(long ? 2 : 32) ? random(193) : random(2 ** 32),
  }));
}

export function encodeRows(rows, label) {
  if (label !== "binary" && label !== "compact") {
    const text = Buffer.from(rows.map(row => JSON.stringify(row) + "\n").join(""));
    return label === "gzip" ? gzipSync(text, { level: 1 }) : text;
  }
  const buffer = Buffer.alloc(rows.length * 8);
  let offset = 0;
  for (let i = 0; i < rows.length; i++) {
    const { cached, status, duration_ms } = rows[i];
    if (typeof cached !== "boolean" || !Number.isInteger(status) || !Number.isInteger(duration_ms)) {
      throw new TypeError("Expected a boolean and two integers");
    }
    if (label === "compact") {
      if (status < 0 || status > 65535 || duration_ms < 0 || duration_ms > 0xffffffff) {
        throw new RangeError("Unsigned field out of range");
      }
      const high = duration_ms >>> 14;
      const header = status | (Number(cached) << 16) | (duration_ms << 17 & 0x7fffffff);
      offset = buffer.writeUInt32LE((header | (high ? 0x80000000 : 0)) >>> 0, offset);
      if (high) offset = buffer.writeUInt32LE(high, offset);
      continue;
    }
    // Buffer writers also check the unsigned field ranges.
    buffer.writeUInt16LE(status, i * 8);
    buffer[i * 8 + 2] = Number(cached);
    buffer.writeUInt32LE(duration_ms, i * 8 + 4);
  }
  return label === "compact" ? buffer.subarray(0, offset) : buffer;
}

export function wireInputs(rows = wireRows(), start = 0, count = 3) {
  const groups = ranges(16).map(([lo, hi]) => {
    const values = rows.filter(r => !r.cached && r.status >= 200 && r.status <= 299 && r.duration_ms <= hi)
      .map(r => r.duration_ms);
    return { lo, hi, count: values.length, sum: values.reduce((a, b) => a + b, 0),
      min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null };
  });
  const expected = JSON.stringify({ records: rows.length, groups });
  if (expected.length > 1024) throw new Error("Response exceeds the case padding");
  return wireCases.slice(start, start + count).map(({ name, label, type }, i) => ({
    label, type, path: "/" + name + "?case=" + label, status: 200,
    body: encodeRows(rows, label.split("-")[0]), expected: expected.padEnd(1024 + start + i),
  }));
}

export function compactInputs() {
  return [...wireInputs(wireRows(), 0, 4), ...wireInputs(wireRows(true), 4, 4)];
}

export function decoderInputs() {
  const rows = [wireInputs(wireRows(), 2, 2), wireInputs(wireRows(true), 6, 2)];
  return decoderCases.map(({ name, label, type }, i) => {
    const input = rows[Math.floor(i / 3)][name === "binary" ? 0 : 1];
    return { label, type, path: "/" + name + "?case=" + label, body: input.body, status: 200,
      expected: input.expected.trimEnd().padEnd(1024 + i) };
  });
}
