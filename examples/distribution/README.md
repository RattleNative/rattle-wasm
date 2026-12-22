# One-pass latency and image distributions

This [Hono Worker](worker.js) computes a summary and a four-bin histogram in a single Rattle reduction per window. Both POST routes share one 64 KiB Wasm page. The existing [three-route example](../fused/README.md) keeps its original endpoints and response bodies.

## Run locally

Use the [event setup](../events/README.md#run-locally) for the Rattle SDK and Akashi. Run these commands at the repository root.

```sh
npm run test:distribution
npm run bundle:distribution
npx wrangler dev --local --config examples/distribution/wrangler.jsonc
```

The bundle command runs a dry deployment. In another terminal, try both routes.

```sh
printf '%s\n' '{"cached":false,"status":200,"duration_ms":9}' '{"cached":false,"status":299,"duration_ms":132}' |
  curl -sS --data-binary @- http://localhost:8787/latency
printf '\377\000\000\377\000\000\377\000' |
  curl -sS --data-binary @- http://localhost:8787/rgba
```

## POST /latency

The input is JSON Lines. The [latency rule](../reports/latency.rt) selects uncached records with status 200–299 and an unsigned 32-bit integer `duration_ms`. The [reducer](latency.rt) updates count, sum, minimum, maximum, and the corresponding bin using each accepted value. The bins cover 0–9, 10–99, 100–999, and 1,000 or more milliseconds. The example returns the following result.

```json
{"records":2,"matched":2,"sum":141,"min":9,"max":132,"bins":[1,0,1,0]}
```

Blank and malformed rows contribute only to `records`. An unterminated final row is allowed. A row longer than 32,456 bytes before LF returns 413 and discards all totals. When nothing matches, both extrema are null. The host accumulates the sum with BigInt and emits decimal digits in the JSON number. Clients that need exact large integers should preserve those digits during decoding.

## POST /rgba

Send raw, complete four-byte RGBA pixels. Luma includes transparent pixels. The [SIMD reducer](rgba.rt) uses the same rounded integer luma as [grayscale](../grayscale/src/lib.rt). The bins cover 0–63, 64–127, 128–191, and 192–255. Alpha 255 counts as opaque. The example returns the following result.

```json
{"pixels":2,"opaque":1,"luma":106,"bins":[1,1,0,0]}
```

A partial final pixel returns 400. The vector loop counts bits 6 and 7 of each luma value and their intersection. These three counts and the pixel count determine the four bins without indexing a counter array per pixel. The scalar tail handles up to three pixels.

## Memory and build

The [adapter](http.js) reads up to four windows into request-owned storage. Each JSON window is 32,457 bytes including one extra byte for LF. Each RGBA window is 32,640 bytes. The adapter passes complete lines or pixels into Wasm once per window. It copies all scalar results into request-owned totals before the next asynchronous read. Concurrent uploads can increase host memory even though Wasm memory is fixed.

The build stages each reducer as a child of its existing Rattle module. Results occupy at most 72 bytes at the host base. The input descriptor starts at offset 96 and input starts at offset 128. The `COMBINED` build constant selects the reduction. The separate control computes the histogram and then invokes the original summary export on the same bytes. The second call overwrites only the leading summary words. See the [benchmark](../../bench/distribution/README.md) for details.
