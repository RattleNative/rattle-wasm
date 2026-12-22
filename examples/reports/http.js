import { bindEvents } from "../events/binding.js";
import { createWorker } from "../events/fetch.js";

export function reportsWorker(module) {
  return createWorker(bindEvents(module), {
    "/cache/misses": "misses",
    "/http/errors": "errors",
    "/http/uncached-errors": "outages",
    "/http/fastest": "fastest",
    "/http/slowest-uncached": "slowest",
    "/http/latency": "latency",
  });
}
