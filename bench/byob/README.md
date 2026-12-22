# Can Workers read directly into Wasm memory?

Keep the request-local BYOB buffer and the synchronous copy into Wasm. Both tested runtimes reject a Wasm-backed destination, even with a private instance for every request. The local HTTP experiment puts the cost of an additional copy near 1–3% of main-thread CPU for these 1 MiB uploads. Eliminating this operation alone is unlikely to change application throughput much.

## Request stream compatibility

On December 22, 2026, the [probe](worker.js) ran against incoming HTTP bodies in workerd 2026-12-16 and a temporary Cloudflare Worker. Both used compatibility date `2026-12-01`. The same [client](check.js) checked eight concurrent one-byte requests per cell with a distinct marker in each lane. All 32 observations on each runtime matched the [Cloudflare results](../results/byob-cloud.json).

| Reader | Ordinary ArrayBuffer | Wasm memory buffer |
| --- | --- | --- |
| `read(view)` | 8 transfers | 8 TypeErrors |
| `readAtLeast(1, view)` | 8 transfers | 8 TypeErrors |

Both targets began at byte 32,808 in a 64 KiB buffer with 32,728 bytes available. The ordinary view ended with zero length and the returned view held the marker. The Wasm destination retained its length and its first byte stayed zero. The error was `Unable to use non-detachable ArrayBuffer`.

The [Streams pull-into algorithm](https://streams.spec.whatwg.org/#readable-byte-stream-controller-pull-into) transfers the underlying buffer. The [WebAssembly JavaScript API](https://www.w3.org/TR/wasm-js-api-2/#memories) sets a detach key on a Wasm memory buffer. A subarray still refers to that same buffer. Cloudflare's [readAtLeast extension](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/) changes the minimum read size. It rejected the same destination in this test.

The [fused example](../../examples/fused/README.md) shares a page across all three routes. An asynchronous write into shared scratch would also need exclusive ownership until the read and consumption finish. Creating an instance per request would add one 64 KiB linear memory per concurrent upload and still encounter the transfer restriction. The probe uses separate instances to isolate this question. The application continues to share one page and only uses it synchronously.

## Local HTTP cost

The [workerd driver](../copies.py) rotates three versions of the same Hono routes with four-window BYOB reads. The [wrapper](copies.js) writes each real block to the actual Wasm destination zero, four, or sixteen extra times immediately before the normal binding. Every version retains the binding's required write. Each 1 MiB upload makes 33 calls. JSON copies an extra 288 bytes of partial rows per pass. The [tests](../../test/byob.test.js) check the destination offsets and byte counts.

CPU columns show median main-thread microseconds per HTTP request over 18 rounds. The last two columns use the median of paired differences from the baseline, divided by the number of extra passes.

| Input | Normal | +4 passes | +16 passes | µs per extra pass at +4 | µs per extra pass at +16 |
| --- | ---: | ---: | ---: | ---: | ---: |
| JSON Lines | 774.16 | 818.23 | 932.37 | 11.49 | 9.95 |
| Text | 486.04 | 521.38 | 679.71 | 9.27 | 11.54 |
| RGBA | 453.02 | 491.73 | 642.06 | 9.48 | 11.67 |

The 16-pass estimate divided by the normal CPU median is 1.3% for JSON, 2.4% for text, and 2.6% for RGBA. Extra passes can reuse hot cache lines. This estimates incremental work and cannot predict an exact saving from removing the first copy. It excludes any benefit from changing the transport itself. No deployed Worker ran an unsupported zero-copy path.

The baseline median process peak RSS was 87.32, 86.50, and 86.39 MiB respectively. The extra writes reuse the existing destination. These [local process measurements](../results/copies.json) include workerd and V8 and cannot establish a per-request memory reduction on Cloudflare.

## Synchronous replay

The [Node.js control](resident.js) verifies that each 1 MiB fixture consists of 64 identical 16 KiB blocks. It loads one block before timing and calls the same export on each iteration, with or without copying the next block. An initial call verifies all fields against the fixture totals, including word boundaries. Each timed batch checks a checksum and verifies the resident bytes. JSON uses complete lines and the aggregate export. This isolates synchronous work and omits Fetch, prefix framing, and asynchronous reads.

Median thread CPU in microseconds per 1 MiB replay over 36 measured rounds after 12 warm-ups. The last column divides the two kernel medians.

| Input | Copy only | Copy and compute | Already resident | Speedup |
| --- | ---: | ---: | ---: | ---: |
| JSON Lines | 8.76 | 374.12 | 365.99 | 1.02× |
| Text | 8.28 | 105.23 | 97.38 | 1.08× |
| RGBA | 8.28 | 83.75 | 75.95 | 1.10× |

The [raw samples](../results/resident.json) include wall time and CPU. The resident case is useful for estimating the value of keeping intermediate results in Wasm across several operations. It requires identical inputs here and cannot process arbitrary uploads by skipping writes.

## Reproduce

Use the [fused build prerequisites](../../examples/fused/README.md) and two available Linux CPUs. The recorded host used an AMD Ryzen AI Max+ 395 and Node.js 26.13.1. Both benchmark files record the same Wasm hash.

```sh
npm run test:fused
ROUNDS=18 WORKERD_CPUS=4 taskset -c 7 npm run bench:copies
```

The driver writes `build/resident.json` and `build/copies.json`. Each fresh workerd process receives 48 warm-ups and 96 measured requests. All 15,552 timed responses were checked byte for byte.

For an optional live capability check, run `npm run bundle:byob`. Follow the [private staging procedure](../staging/README.md#run-another-comparison) with the single variant `probe`. Transfer only `probe/.cloudflare/output` and `run.mjs`. Use the generated key and an `endpoints.json` file with one `probe` origin. Run `node run.mjs > result.json` in the private directory. The client checks that unauthenticated traffic gets a 404 before sending the 32 probes. Remove the temporary deployment and private files and compare the Worker list with its original state. The recorded trial completed these cleanup checks.
