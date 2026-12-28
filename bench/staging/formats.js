import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { schedule } from "../groups/shared-inputs.js";

export async function measureFormats({ formats: origin }, key, { clients, rounds = 3 }) {
  const plan = schedule(clients, rounds);
  const lanes = [];
  const samples = [];
  try {
    await Promise.all(Array.from({ length: clients }, async (_, lane) => {
      const worker = new Worker(new URL("./format-lane.mjs", import.meta.url), { workerData: { origin, key, lane } });
      lanes[lane] = worker;
      const [status] = await once(worker, "message");
      if (status !== "ready") throw new Error("Producer initialization failed");
    }));
    const started = Date.now();
    for (const { round, cells } of plan) {
      const burst = await Promise.all(lanes.map(async (worker, lane) => {
        worker.postMessage({ cell: cells[lane], index: samples.length + lane, round });
        const [result] = await once(worker, "message");
        return result;
      }));
      samples.push(...burst);
    }
    return { started, ended: Date.now(), clients, rounds, node: process.version, samples };
  } finally {
    await Promise.all(lanes.map(worker => worker.terminate()));
  }
}
