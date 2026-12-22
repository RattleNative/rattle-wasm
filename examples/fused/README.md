# Three streaming routes on one Wasm page

The [Worker](worker.js) uses Hono for routing and exposes three POST endpoints. It compiles the existing Rattle sources together and creates one WebAssembly instance when the Worker module loads. All three routes use the [request-owned stream reader](../../worker/windows.js).

| Route | Input | Response |
| --- | --- | --- |
| `/http/latency` | JSON Lines, up to 32,456 bytes per line | Record and match counts, sum, minimum, and maximum for [uncached successful requests](../reports/latency.rt) |
| `/words` | Arbitrary bytes | LF, [word](../README.md#streaming-word-count), and byte counts |
| `/rgba` | Complete four-byte RGBA pixels | Pixel count, opaque pixel count, and [summed luma](../README.md#streaming-rgba-summary) |

An oversized JSON line returns 413. A partial final pixel returns 400. Both failures discard partial totals. The word and RGBA routes can accept more than one page per upload.

## Run locally

Follow the [event setup](../events/README.md) for Akashi and the SDK. The hybrid scanner is included in this repository. No Rason checkout is required.

```sh
npm run test:fused
npm run bundle:fused
npx wrangler dev --local --config examples/fused/wrangler.jsonc
```

The bundle command performs a dry run. In another terminal, try all three routes against the same running Worker.

```sh
printf '%s\n' '{"cached":false,"status":200,"duration_ms":7}' | curl -sS --data-binary @- http://localhost:8787/http/latency
printf 'one two\n' | curl -sS --data-binary @- http://localhost:8787/words
printf '\377\000\000\377' | curl -sS --data-binary @- http://localhost:8787/rgba
```

## Batch reads for large uploads

The default reader requests one kernel window at a time. To try a larger transport buffer, change the export in [worker.js](worker.js) and keep its imports.

```js
export default fusedWorker(module, { windowsPerRead: 2 });
```

Choose a positive integer at configuration time. The option takes effect on BYOB streams with [Workers readAtLeast](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/). Standard byte readers and ordinary streams keep a single window. A short Content-Length can reduce the initial allocation. The reader always uses the actual bytes to determine the end of the upload.

Two windows allow a request-local buffer of 64,914 bytes for JSON or 65,456 bytes for words and RGBA. In the [Cloudflare trial](../../bench/staging/handoff.md), this setting used the least mean CPU across the large uploads. One window had the lowest median client latency. The Wasm page and line limit stay the same. Larger reads can delay rejection of an oversized line and increase memory use during concurrent uploads. See the [local CPU and memory measurements](../../bench/handoff.md) before choosing a width.

### Adaptive reads

To allow larger reads while bounding their extra memory across the three routes, set the option on the fused Worker.

```js
export default fusedWorker(module, { windowsPerRead: "adaptive" });
```

The [reader](../../worker/windows.js) selects a width once per upload. A Workers BYOB reader can use two windows when the declared body length is at least two kernel windows and fewer than two other reads on this Worker instance hold the extra space. The length thresholds are 64,914 bytes for JSON and 65,456 for words or RGBA. Unknown lengths, smaller inputs, ordinary readers, and excess uploads use one window immediately. Actual data still determines EOF and line validation.

Two simultaneous extra windows cost at most 65,456 bytes in total on top of the ordinary per-request buffers. This bound covers the extra buffer capacity on one instance. It excludes other allocations and the separate 64 KiB Wasm page. A slow request can hold a slot until the reader finishes. The reader releases it on success, cancellation, or error. In-flight uploads never switch widths. The [Cloudflare comparison](../../bench/staging/adaptive.md) reports the selected widths and a local test of eight overlapping uploads.

## How the instance is shared

The [build script](../../tools/json.sh) stages the latency schema, word counter, and RGBA reducer as modules in the same crate. One backend invocation emits `build/fused-hybrid.wasm` using the compact profile. There are no runtime imports. This is a source-level build for these kernels. It cannot merge arbitrary precompiled Wasm files.

The host region starts at byte 32,768. The following offsets are relative to that base.

| Offsets | Use |
| --- | --- |
| 0–23 | Three word-count or RGBA result fields |
| 24–39 | Cached slice descriptor shared by the two byte kernels |
| 40–32,767 | Up to 32,728 input bytes for either byte kernel |
| 56–103 | JSON report results, including the consumed length for prefix calls |
| 104–119 | JSON slice descriptor, reconstructed on every call |
| 311–32,767 | JSON prefix window with space for a terminating LF |
| 312–32,767 | Final JSON input window |

JSON scratch overlaps the byte input. The [report binding](../events/binding.js) rebuilds its descriptor after any byte input could have overwritten it. It leaves offsets 24–39 untouched so the [byte binding](../bytes.js) can reuse the last length even when a report intervenes. Both byte kernels use the same binding factory. Each callback consumes its result synchronously before any await. Only owned JavaScript totals and request-local input buffers survive the read loop.

The [tests](../../test/fused.test.js) check instance count, page size, full windows, repeated lengths, invalid inputs, and interleaved requests. See the [paired measurements](../../bench/staging/fusion.md) for the tradeoffs.
