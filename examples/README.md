# Standalone Cloudflare Workers

These four examples compile Rattle source directly to import-free Wasm. Each has a separate Fetch entry point and Wrangler configuration. They share the SDK and npm dependencies and require neither Akashi nor rustc.

| Worker | Rattle input and output | Profile | Initial linear memory |
| --- | --- | --- | ---: |
| [Pagination](pagination/src/lib.rt) | Three scalar exports with unsigned inputs and results | Default | None |
| [Word count](words/src/lib.rt) | Borrowed bytes and a tuple of three counts | `--compact` | 64 KiB |
| [Grayscale](grayscale/src/lib.rt) | Mutable RGBA bytes and a success flag | `--memory` | 128 KiB |
| [RGBA summary](rgba/stream.js) | Total pixels, opaque pixels, and summed luma | `--compact` | 64 KiB |

## Run locally

Run commands from the repository root. Follow [SDK setup](../README.md#quick-start) or set `RATTLE_WASM_SDK` to a relocated SDK after installing the project dependencies with `npm ci`.

```sh
npm run build:examples
npm run test:examples:wasm
npm run bundle:examples
npm run dev:example -- pagination
```

The build writes the MIR, WAT, and Wasm files under `build/`. The bundle command uses Wrangler's dry run and writes each Worker under `dist/<name>/`. Append `-- words` or another example name to either command to select a single Worker. Run one local dev server at a time and use another terminal for the requests below.

### Pagination

The [Worker](pagination/worker.js) accepts GET requests with one value each for `total`, `size`, and `page`. All three must be unsigned decimal integers at most 4,294,967,295. Only `total` can be zero. Duplicate parameters, leading zeros, and invalid numbers return 400. Pages start at one.

```sh
curl 'http://localhost:8787/?total=53&size=20&page=3'
# {"pages":3,"offset":40,"count":13}
```

A page beyond the last one has an offset equal to the total and a count of zero. The formulas avoid overflow near the u32 limit. The JS binding converts signed Wasm i32 results back to unsigned numbers.

### Word count

Start `npm run dev:example -- words`. The [Worker](words/worker.js) accepts a POST body up to 32,728 bytes. It counts LF bytes, runs of bytes separated by ASCII whitespace, and total bytes. A final line without LF contributes no line break. The input is never decoded as Unicode.

The optimized build uses Wasm SIMD for 64-byte blocks and 16-byte remainders. It counts the set bits in the LF mask and in a second mask marking each non-whitespace byte immediately after whitespace. One bit carries the previous byte's classification across blocks and into the scalar tail. See the [performance comparison](../bench/blocks.md) for the effect of SIMD and Binaryen on CPU time and module size.

```sh
printf 'hello world\n' | curl --data-binary @- http://localhost:8787/
# {"lines":1,"words":2,"bytes":12}
```

### Streaming word count

For longer uploads use the separate [streaming entry point](words/stream-worker.js). It accepts POST with the same counting rules and response as the bounded Worker. It imposes no application-level total byte limit. A word can span multiple reads. The [adapter](words/stream.js) keeps only counters and a boundary bit between blocks, plus a 32,728-byte request buffer for byte streams. The Wasm page stays fixed at 64 KiB. The original Worker still returns 413 above its input limit.

```sh
npm run bundle:words:stream
npx wrangler dev --local --config examples/words/wrangler.stream.jsonc
```

From another terminal, send a single word that spans many windows.

```sh
head -c 1048576 /dev/zero | tr '\000' x | curl --data-binary @- http://localhost:8787/
# {"lines":0,"words":1,"bytes":1048576}
```

The [local benchmark](../bench/scan.md) compares two readers with the same Wasm binary and includes a Hono control using the same window size.

### Grayscale

Start `npm run dev:example -- grayscale`. The [Worker](grayscale/worker.js) accepts a POST body containing up to 65,496 bytes of raw RGBA pixels, four bytes per pixel in red, green, blue, alpha order. Decode PNG or JPEG files before sending pixels. The result is an application/octet-stream response with the same length and alpha bytes. A partial pixel returns 400 before any mutation.

```sh
printf '\377\000\000\377' | curl -sS --data-binary @- http://localhost:8787/ | od -An -tu1
# 77 77 77 255
```

The Rattle loop rounds the weighted sum of red, green, and blue using integer weights of 77, 150, and 29 divided by 256. It writes the same brightness into all three channels.

### Streaming RGBA summary

Start `npm run dev:example -- rgba`. POST raw, uncompressed RGBA pixels in red, green, blue, alpha order. The [Worker](rgba/worker.js) returns the number of pixels, the number with alpha 255, and the sum of the rounded grayscale values across all pixels. Alpha does not scale the luma. A partial final pixel returns 400 and discards all accumulated counts. An empty upload returns three zeros.

```sh
printf '\377\000\000\377\000\377\000\100' | curl -sS --data-binary @- http://localhost:8787/
# {"pixels":2,"opaque":1,"luma":226}
```

The [Rattle implementation](grayscale/src/lib.rt) shares the grayscale conversion formula. It uses Wasm SIMD to summarize four pixels at a time, then processes the remaining complete pixels individually. See the [kernel and HTTP measurements](../bench/pixels.md). The compact build exports only `rgba::summary`. One 32,728-byte window holds 8,182 pixels. The [streaming adapter](rgba/stream.js) keeps only three totals between windows, so the upload can span many pages without enlarging Wasm memory.

## Memory and request lifetime

The bounded word counter and grayscale Worker enforce their byte limits while [reading the body](../worker/body.js). Oversized requests return 413. Each module instance reserves 24 bytes for the result and 16 bytes for a slice descriptor. The [binding](bytes.js) writes the input after these fields. The compact module exposes its host offset through `__input_base`. The standard memory profile starts host storage at byte 65,536.

The [POST handler](post.js) finishes asynchronous input reads before accessing Wasm. All subsequent operations run synchronously. The grayscale Worker hands the exact Wasm view directly to the response constructor. [Fetch copies the bytes](https://fetch.spec.whatwg.org/#concept-bodyinit-extract) synchronously, so the Worker can reuse the buffer without a separate JavaScript snapshot. Other HTTP methods return 405 with the supported method in the Allow header.

## Validate and compare

- `npm run test:examples:wasm` runs HTTP tests in local workerd and recompiles the three byte kernels under the other memory profile. The tests compare results and mutations across both layouts.
- `npm run test:examples` also compiles the same sources with the native Rattle baseline compiler. This requires the bootstrapped Rattle tree. The [native driver](../test/examples.rt) uses the unproved linker. These comparisons test behavior and provide no proof of Wasm correctness.
- `npm run bench:examples` checks equivalent JS outputs, then measures warmed kernels, including Wasm data transfers. See the [benchmark notes](../bench/backend.md#paired-nodejs-measurements).

## Deploy one Worker

Review the target account and the chosen Wrangler configuration. Each configuration points to a distinct Worker name. For example, these commands build and publish only the word counter.

```sh
npm run build:examples -- words
npx wrangler deploy --config examples/words/wrangler.jsonc
```

The root `npm run deploy` targets the Akashi compatibility Worker.
