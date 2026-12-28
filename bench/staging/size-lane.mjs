import { producers } from "../../build/group-sdk/reports.js";
import { sizeInputs } from "../groups/size-inputs.js";
import { encodeRows } from "../groups/wire-inputs.js";
import { startLane } from "./producer-lane.js";

const { latency } = producers;
startLane("sizes", latency.path, sizeInputs(latency.contentType), ({ rows, arm }) =>
  arm === "compact" ? latency.encode(rows) : encodeRows(rows, arm === "jsrows" ? "jsonl" : arm));
