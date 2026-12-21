// Exercise synchronous handler stages in workerd. Only the driver calls this
// Worker. Each request times a batch, without a network trip per iteration.
import { createRouter } from "../examples/router/router.js";
import { createWorker } from "../examples/router/fetch.js";
import router from "../build/router.wasm";

const match = createRouter(router, [
  ["/health", "exact", 0], ["/users", "param", 7], ["/assets", "wildcard", 8],
  ["/org", "segments", 9, ":user/items/:item"],
]);
const worker = createWorker(match);
const paths = ["/health", "/users/42", "/assets/css/app.css", "/org/a/items/42"];
const hits = paths.map(match);
const urls = paths.map((path, i) => "https://example.org" + path + (i === 1 ? "?tab=info" : ""));
const iterations = 4096;

export default {
  fetch(request) {
    const requests = urls.map(url => new Request(url));
    const stages = {
      pathname: i => new URL(requests[i].url).pathname.length,
      lookup: i => match(paths[i]).capture.length,
      stringify: i => JSON.stringify(hits[i]).length,
      response: i => Response.json(hits[i]).status,
      fetch: i => worker.fetch(requests[i]).status,
    };
    const stage = stages[new URL(request.url).pathname.slice(1)];
    let sum = 0;
    for (let i = 0; i < iterations; i++) sum += stage(i % paths.length);
    return Response.json({ sum, iterations });
  },
};
