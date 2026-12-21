import reports from "../../build/reports.wasm";
import { bindEvents } from "../events/binding.js";
import { createWorker } from "../events/fetch.js";

export default createWorker(bindEvents(reports), {
  "/cache/misses": "misses",
  "/http/errors": "errors",
  "/http/uncached-errors": "outages",
  "/http/fastest": "fastest",
  "/http/slowest-uncached": "slowest",
  "/http/latency": "latency",
});
