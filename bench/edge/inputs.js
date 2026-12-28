import { rotateKeys } from "../groups/line-inputs.js";
import { edgeFastNames, edgeNames } from "../staging/variants.js";

export const populations = ["gateway", "webhook", "analytics1k", "analytics16k"];

export const sharedPopulations = ["gateway", "webhook", "ordered", "rotating"];

export function edgeInputs(fast = false, shared = false) {
  const arms = fast ? edgeFastNames : edgeNames;
  const gateway = [{ priority: true, region: 3, units: 750 }];
  const payments = Array.from({ length: 64 }, (_, i) => ({
    paid: i % 5 !== 0, currency: i % 4 ? 840 : 978, cents: (i + 1) * 1281,
  }));
  const events = Array.from({ length: 16384 }, (_, i) => ({
    hit: i % 7 < 5, region: i % 8, bytes: i % 31 ? i * 53 % 16000 : 4294967295 - i,
  }));
  const analytics = shared ? [events, events.map(rotateKeys)] : [events.slice(0, 1024), events];
  const cases = [gateway, payments, ...analytics].flatMap((rows, index) => {
    const name = ["gateway", "webhook", "analytics", "analytics"][index];
    const path = name === "gateway" ? "/gateway/12345" : "/" + name;
    const answer = name === "gateway" ? { tenant: 12345, shard: 57, cost: 1500 }
      : name === "webhook" ? { records: rows.length, net_cents: rows.filter(r => r.paid && r.currency === 840)
          .map(r => Math.floor(r.cents * 98 / 100)) }
      : { records: rows.length, regions: Array.from({ length: 8 }, (_, region) => {
          const group = rows.filter(r => r.region === region);
          const hits = group.filter(r => r.hit);
          const sum = list => list.reduce((n, r) => n + r.bytes, 0);
          return { region, requests: group.length, hits: hits.length, bytes: sum(group), saved: sum(hits) };
        }) };
    const plain = Buffer.byteLength(serialize(rows, name));
    const field = ["units", "cents", "bytes", "bytes"][index];
    const packed = rows.reduce((n, row) => n + (row[field] >= 16384 ? 8 : 4), 0);
    return arms.map(arm => ({
      population: (shared ? sharedPopulations : populations)[index], name, path, rows, arm, status: 200,
      bytes: arm.endsWith("packed") ? packed : plain, expected: JSON.stringify(answer),
      type: arm.endsWith("packed") ? "application/vnd.rattle.compact.v1; schema=" + name
        : name === "gateway" ? "application/json" : "application/x-ndjson",
    }));
  });
  return [false, true].flatMap(warm => cases.map((f, i) => {
    const id = i + (warm ? 16 : 0);
    return { ...f, warm, label: String(id).padStart(2, "0"), expected: f.expected.padEnd(1025 + id) };
  }));
}

export function serialize(rows, name) {
  return name === "gateway" ? JSON.stringify(rows[0]) : rows.map(r => JSON.stringify(r) + "\n").join("");
}
