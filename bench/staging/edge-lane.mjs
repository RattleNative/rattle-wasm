import { producers } from "../../build/edge/worker.js";
import { edgeInputs, serialize } from "../edge/inputs.js";
import { startLane } from "./producer-lane.js";

startLane("edge", null, edgeInputs(), ({ arm, name, rows }) =>
  arm.endsWith("packed") ? producers[name].encode(rows) : Buffer.from(serialize(rows, name)));
