import { formatInputs, produce } from "../groups/format-inputs.js";
import { startLane } from "./producer-lane.js";

startLane("formats", "/events", formatInputs(), produce);
