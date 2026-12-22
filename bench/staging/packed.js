import { javascript } from "../handoff.js";
import { summarizePacked } from "../bytes/rgba.js";

// Match the four-window Hono control in the local RGBA benchmark.
export default javascript(4, summarizePacked);
