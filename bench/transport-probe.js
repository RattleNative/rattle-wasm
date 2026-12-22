// Run separately so counting reads never changes a timed Worker.
import { bindByteExports } from "../examples/bytes.js";
import { imageHandler } from "./transport.js";

export function probe(module) {
  const kernel = bindByteExports(new WebAssembly.Instance(module).exports)("akashi::rgba::summary");
  return {
    async fetch(request) {
      const mode = new URL(request.url).pathname.slice(1);
      const counts = { reads: 0, calls: 0, copied: 0 };
      const handler = imageHandler({
        capacity: kernel.capacity,
        run(bytes) {
          counts.calls++;
          counts.copied += bytes.length;
          return kernel.run(bytes);
        },
      }, mode);
      const response = await handler.fetch({
        method: request.method, headers: request.headers,
        arrayBuffer() {
          counts.reads++;
          return request.arrayBuffer();
        },
        body: {
          getReader(options) {
            const reader = request.body.getReader(options);
            return {
              readAtLeast: reader.readAtLeast && ((n, target) => {
                counts.reads++;
                return reader.readAtLeast(n, target);
              }),
              read(...args) {
                counts.reads++;
                return reader.read(...args);
              },
              releaseLock: () => reader.releaseLock(),
            };
          },
        },
      });
      return Response.json({ ...counts, result: await response.json() });
    },
  };
}
