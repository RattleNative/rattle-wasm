import worker from "../examples/grayscale/worker.js";

// Hold both responses inside one isolate. Reading the first after a second
// conversion exposes a borrowed response body even without network delays.
export default {
  async fetch(request) {
    const first = await worker.fetch(request);
    const overwrite = new Uint8Array(65496).fill(7);
    await worker.fetch(new Request(request.url, { method: "POST", body: overwrite }));
    return first;
  },
};
