// A dedicated producer thread keeps synchronous encoding off other sockets.
import http from "node:http";
import https from "node:https";
import { parentPort, workerData } from "node:worker_threads";
import { formatInputs, produce } from "../groups/format-inputs.js";
import { sendHttp } from "./upload.js";

const { origin, key, lane } = workerData;
const { Agent } = new URL(origin).protocol === "https:" ? https : http;
const pool = new Agent({ keepAlive: true, maxSockets: 1 });
const inputs = formatInputs();
parentPort.on("message", async ({ cell, index, round }) => {
  const input = inputs[cell];
  const url = new URL("/events?cell=" + input.label + "&sample=" + index, origin);
  const times = {};
  const start = performance.now();
  const before = process.threadCpuUsage();
  const body = produce(input);
  const { user, system } = process.threadCpuUsage(before);
  const encoded = performance.now();
  const res = await sendHttp(url, key, body, times, AbortSignal.timeout(30000), pool, false, input.type);
  const end = performance.now();
  const { ready, sent, headers, reused } = times;
  const [ray, colo] = (res.headers.get("cf-ray") ?? "").split("-");
  const spare = res.headers.get("X-Stage-Spare");
  const first = res.headers.get("X-Stage-First");
  const windows = Number(res.headers.get("X-Stage-Windows"));
  if (body.length !== input.bytes || res.status !== 200 || res.text !== input.expected ||
      res.headers.get("X-Stage-Cell") !== input.label || Number(res.headers.get("X-Stage-Bytes")) !== input.decoded ||
      !Number.isSafeInteger(windows) || windows < 1 || !["0", "1"].includes(first) ||
      !(input.arm === "gzip" ? spare === "sized" : ["hit", "miss", "sized"].includes(spare)) ||
      typeof reused !== "boolean" || !(start <= encoded && encoded <= ready && ready <= sent && sent <= headers && headers <= end)) {
    throw new Error("Invalid format response for cell " + input.label + " with status " + res.status);
  }
  const elapsed = t => +(t - start).toFixed(3);
  parentPort.postMessage({ variant: "formats", index, cell, round, lane, windows, reused, spare, first: first === "1",
    bytes: body.length, encodedMs: elapsed(encoded), producerUs: user + system, readyMs: elapsed(ready),
    sentMs: elapsed(sent), headersMs: elapsed(headers), ms: elapsed(end), status: res.status, ok: true, ray, colo });
});
parentPort.postMessage("ready");
