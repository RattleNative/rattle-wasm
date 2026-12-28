import http from "node:http";
import https from "node:https";
import { schedule, sharedInputs } from "../groups/shared-inputs.js";
import { sendHttp } from "./upload.js";

export async function measureShared({ shared }, key, { clients, rounds = 3 }) {
  const inputs = sharedInputs();
  const bursts = schedule(clients, rounds);
  const { Agent } = new URL(shared).protocol === "https:" ? https : http;
  // A separate one-socket pool per lane prevents reuse on a different lane.
  const pools = Array.from({ length: clients }, () => new Agent({ keepAlive: true, maxSockets: 1 }));
  const samples = [];
  const started = Date.now();
  try {
    for (const { round, cells } of bursts) {
      const batch = await Promise.all(cells.map(async (code, lane) => {
        const index = samples.length + lane;
        const input = inputs[code];
        const url = new URL("/events?cell=" + input.label + "&sample=" + index, shared);
        const times = {};
        const start = performance.now();
        const res = await sendHttp(url, key, input.body, times, AbortSignal.timeout(30000), pools[lane],
          false, "application/x-ndjson");
        const end = performance.now();
        const { headers, sent, ready, reused } = times;
        const [ray, colo] = (res.headers.get("cf-ray") ?? "").split("-");
        const spare = res.headers.get("X-Stage-Spare");
        const first = res.headers.get("X-Stage-First");
        const windows = Number(res.headers.get("X-Stage-Windows"));
        if (res.status !== 200 || res.text !== input.expected || res.headers.get("X-Stage-Cell") !== input.label ||
            Number(res.headers.get("X-Stage-Bytes")) !== input.body.length || !Number.isSafeInteger(windows) || windows < 1 ||
            !["hit", "miss"].includes(spare) || !["0", "1"].includes(first) || typeof reused !== "boolean" ||
            !(start <= ready && ready <= sent && sent <= headers && headers <= end)) {
          throw new Error("Invalid shared response for cell " + input.label + " with status " + res.status);
        }
        const elapsed = t => +(t - start).toFixed(3);
        return { variant: "shared", index, round, lane, cell: code, windows, reused, spare, first: first === "1",
          readyMs: elapsed(ready), sentMs: elapsed(sent), headersMs: elapsed(headers), ms: elapsed(end),
          status: res.status, ok: true, ray, colo };
      }));
      samples.push(...batch);
    }
    return { started, ended: Date.now(), node: process.version, clients, rounds, samples };
  } finally {
    for (const pool of pools) pool.destroy();
  }
}
