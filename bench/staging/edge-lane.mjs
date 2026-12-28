import { workerData } from "node:worker_threads";
import { producers } from "../../build/edge/worker.js";
import { edgeInputs, serialize } from "../edge/inputs.js";
import { startLane } from "./producer-lane.js";

const shared = !workerData.endpoints;
const inputs = edgeInputs(shared || Boolean(workerData.endpoints.wasmfused), shared);
startLane(shared ? "edgepool" : "edge", null, inputs, ({ arm, name, rows }) =>
  arm.endsWith("packed") ? producers[name].encode(rows) : Buffer.from(serialize(rows, name)));
