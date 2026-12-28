// Client-side milestones for the isolated Workers. Sending the last byte
// to the local transport does not establish when it arrived at the edge.
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import http from "node:http";
import https from "node:https";
import { decoderCases } from "../groups/lookahead-probe.js";
import { wireCases } from "../groups/wire.js";
import { variants } from "./variants.js";

// A balanced four-format order for each distribution. Alternate which
// distribution runs first while rotating every format through every slot.
export const compactOrders = Array.from({ length: 4 }, (_, round) => {
  const order = [0, 1, 3, 2].map(i => (round + i) % 4);
  const long = order.map(i => i + 4);
  return round % 2 ? long.concat(order) : order.concat(long);
});

export const modes = ["fetch", "pooled", "fresh", "chunks"];
const chunk = 64 * 1024;
const now = () => performance.now();

// Observe only this run's Fetch requests. Associate events by URL because
// multiple lanes can send to the same origin in the same event-loop turn.
function observeFetch() {
  const pending = new Map();
  const seen = new WeakSet();
  const events = [
    ["undici:client:sendHeaders", ({ request, socket }) => {
      const state = pending.get(request.origin + request.path);
      if (!state) return;
      state.ready = now();
      state.reused = seen.has(socket);
      seen.add(socket);
    }],
    ["undici:request:bodySent", ({ request }) => {
      const state = pending.get(request.origin + request.path);
      if (state) state.sent = now();
    }],
  ];
  for (const [name, listen] of events) channel(name).subscribe(listen);
  return {
    async send(url, key, body, state, signal) {
      pending.set(url.href, state);
      try {
        const res = await fetch(url, { method: "POST", body, redirect: "error", signal,
          headers: { "X-Stage-Key": key } });
        state.headers = now();
        return { status: res.status, headers: res.headers, text: await res.text() };
      } finally {
        pending.delete(url.href);
      }
    },
    close() {
      for (const [name, listen] of events) channel(name).unsubscribe(listen);
    },
  };
}

export async function sendHttp(url, key, body, state, signal, agent, streaming, type = "text/plain;charset=UTF-8", paced = false) {
  const secure = url.protocol === "https:";
  const client = secure ? https : http;
  const req = client.request(url, { method: "POST", agent, signal, headers: {
    "X-Stage-Key": key, "Content-Length": body.length, "Content-Type": type,
  } });
  req.once("socket", socket => {
    state.reused = req.reusedSocket;
    const ready = () => { state.ready = now(); };
    if (socket.connecting) socket.once(secure ? "secureConnect" : "connect", ready);
    else ready();
  });
  req.once("finish", () => { state.sent = now(); });
  async function write() {
    if (paced) {
      // Make overlap possible even on fast connections. The edge may still
      // distribute a burst across isolates or buffer it before dispatch.
      req.write(body.subarray(0, 16384));
      await delay(200, undefined, { signal });
      req.end(body.subarray(16384));
    } else if (streaming) {
      for (let offset = 0; offset < body.length; offset += chunk) {
        if (!req.write(body.subarray(offset, offset + chunk))) await once(req, "drain", { signal });
      }
      req.end();
    } else {
      req.end(body);
    }
  }
  async function read() {
    const [res] = await once(req, "response");
    state.headers = now();
    res.setEncoding("utf8");
    let text = "";
    for await (const part of res) text += part;
    return { status: res.statusCode, headers: new Headers(res.headers), text };
  }
  const [response] = await Promise.all([read(), write()]);
  return response;
}

export async function measureUpload(endpoints, key, { clients, fixtures, rounds = 4, paced = false }) {
  const names = variants(endpoints);
  const decoder = names.includes("phases");
  const hold = paced && names.includes("pool4");
  const runtime = names.includes("jsrows") || names.includes("pool4");
  const wire = runtime || decoder || names.includes("jswire");
  const small = fixtures.find(f => f.label === "16-groups-16KiB");
  const large = fixtures.find(f => f.label === "16-groups-1MiB");
  if (!wire && (!names.includes("jsbins") || !small || !large)) throw new Error("Expected isolated group fixtures");
  const payload = wire ? undefined : Buffer.from(large.body);
  const options = { keepAlive: true, maxSockets: clients, maxFreeSockets: clients };
  const pools = { "http:": new http.Agent(options), "https:": new https.Agent(options) };
  const observer = wire ? null : observeFetch();
  const started = Date.now();
  const samples = [];
  let index = 0;

  async function burst(variant, mode, phase, round, position, fixture) {
    const input = fixture ?? (phase === "warmup" ? small : large);
    const bytes = fixture?.body ?? (phase === "warmup" ? Buffer.from(small.body) : payload);
    const batch = await Promise.all(Array.from({ length: clients }, async (_, lane) => {
      const id = index++;
      const url = new URL(input.path, endpoints[variant]);
      url.searchParams.set("sample", id);
      const signal = AbortSignal.timeout(30000);
      const start = now();
      const times = {};
      const res = mode === "fetch"
        ? await observer.send(url, key, input.body, times, signal)
        : await sendHttp(url, key, bytes, times, signal, mode === "fresh" ? false : pools[url.protocol], mode === "chunks", input.type, hold);
      const end = now();
      const { ready, sent, headers, reused } = times;
      if (!(start <= ready && ready <= sent && sent <= headers && headers <= end) ||
          typeof reused !== "boolean" || (mode === "fresh" && reused)) {
        throw new Error("Incomplete or inconsistent transport events for " + mode);
      }
      const elapsed = t => +(t - start).toFixed(3);
      const first = res.headers.get("X-Stage-First");
      const [ray, colo] = (res.headers.get("cf-ray") ?? "").split("-");
      const spare = runtime ? res.headers.get("X-Stage-Spare") : undefined;
      const ok = (!runtime || ["hit", "miss", "sized"].includes(spare)) && res.status === input.status && res.text === input.expected && ["0", "1"].includes(first);
      return { variant, label: input.label, phase, index: id, round, position, mode, lane, reused,
        readyMs: elapsed(ready), sentMs: elapsed(sent), headersMs: elapsed(headers), ms: elapsed(end),
        status: res.status, first: first === "1", ok, ray, colo, spare };
    }));
    samples.push(...batch);
    if (batch.some(s => !s.ok)) throw new Error("Unexpected response from " + variant);
  }

  try {
    if (runtime) {
      // Each origin occupies every position once per distribution. Alternate
      // the first distribution and send a separate full-size warm-up.
      for (let round = -1; round < 4; round++) {
        const order = round < 0 ? names : [0, 1, 3, 2].map(i => names[(round + i) % 4]);
        const indices = round < 0 ? [1, 3] : round % 2 ? [2, 0] : [0, 2];
        for (const i of indices) {
          for (const [pos, name] of order.entries()) {
            const field = names.includes("simdrows") || name === "jsrows" ? "json" : name === "jscompact" ? "js"
              : name === "histogram" ? "histogram" : "wasm";
            await burst(name, "pooled", round < 0 ? "warmup" : "timed", round, pos, fixtures[i][field]);
          }
        }
      }
      return { started, ended: Date.now(), clients, rounds: 4, node: process.version,
        ...(names.includes("pool4") ? { paced: hold } : {}), samples };
    }
    if (wire) {
      const compact = fixtures.length === wireCases.length;
      const orders = decoder ? Array.from({ length: 6 }, (_, r) => [0, 1, 5, 2, 4, 3].map(i => (r + i) % 6))
        : compact ? compactOrders : [[0, 1, 2], [0, 2, 1], [1, 2, 0], [2, 1, 0], [2, 0, 1], [1, 0, 2]];
      const labels = decoder ? decoderCases.map(f => f.label).join() : compact ? wireCases.map(f => f.label).join() : "jsonl,gzip,binary";
      if (fixtures.map(f => f.label).join() !== labels) throw new Error("Expected wire fixtures");
      for (const input of fixtures) {
        const warm = compact || decoder ? {
          ...input, path: input.path + "-warm", expected: input.expected + " ".repeat(fixtures.length),
        } : input;
        for (const name of names) await burst(name, "pooled", "warmup", -1, -1, warm);
      }
      for (const [round, indices] of orders.entries()) {
        const order = round % 2 ? names.toReversed() : names;
        for (const i of indices) {
          for (const [position, name] of order.entries()) await burst(name, "pooled", "timed", round, position, fixtures[i]);
        }
      }
      return { started, ended: Date.now(), clients, rounds: orders.length, node: process.version, samples };
    }
    // Warm both independent connection pools at the full concurrency.
    for (const mode of ["fetch", "pooled"]) {
      for (const name of names) await burst(name, mode, "warmup", -1, -1);
    }
    for (let round = 0; round < rounds; round++) {
      const order = round === 1 || round === 2 ? names.toReversed() : names;
      for (let pos = 0; pos < modes.length; pos++) {
        const mode = modes[(round + [0, 1, 3, 2][pos]) % modes.length];
        for (const [position, name] of order.entries()) await burst(name, mode, "timed", round, position);
      }
    }
    return { started, ended: Date.now(), clients, rounds, node: process.version, samples };
  } finally {
    observer?.close();
    for (const pool of Object.values(pools)) pool.destroy();
  }
}
