import { workerData } from "node:worker_threads";
import { producers } from "../../build/edge/worker.js";
import { edgeInputs, serialize } from "../edge/inputs.js";
import { startLane } from "./producer-lane.js";

startLane("edge", null, edgeInputs(Boolean(workerData.endpoints.wasmfused)), ({ arm, name, rows }) =>
  arm.endsWith("packed") ? producers[name].encode(rows) : Buffer.from(serialize(rows, name)));
