# RGBA SIMD on Cloudflare Workers

For 1 MiB uploads, SIMD used **31.4% less weighted mean CPU than scalar Wasm** and **65.1% less than packed JavaScript** in Workers Analytics. High JavaScript outliers influenced the mean. Weighted median CPU fell by **41.8%** against scalar Wasm and **26.8%** against JavaScript. Client latency did not improve consistently.

Three temporary Workers used Hono, the same BYOB reader, and four 32,728-byte windows per read. [Packed JS](../bytes/rgba.js) uses integer multiplication and a branch-free alpha count. The [two Wasm modules](../results/pixels.json) matched the hashes from the local study. Both shared one 64 KiB page across three routes. The test sent only the [repeating RGBA fixture](stats.js).

## Sampled CPU on 1 MiB requests

Each time is in microseconds. [Analytics](../results/pixel-stage-metrics.json) includes warm-ups and requests that were first on an isolate. The report weights each sample by its interval and uses nearest ranks for percentiles. Response lengths uniquely identify the inputs, with 43 bytes for 16 KiB and 48 bytes for 1 MiB. Sample counts are unweighted.

| Clients | Variant | Samples | Mean | p50 | p95 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | Packed JS | 23 | 2,829 | 1,303 | 9,828 |
| 4 | Scalar Wasm | 25 | 2,497 | 1,998 | 5,377 |
| 4 | SIMD Wasm | 25 | 1,565 | 1,097 | 3,926 |
| 8 | Packed JS | 47 | 4,882 | 5,325 | 10,972 |
| 8 | Scalar Wasm | 40 | 1,944 | 1,788 | 3,094 |
| 8 | SIMD Wasm | 43 | 1,409 | 1,130 | 3,530 |
| Combined | Packed JS | 70 | 4,188 | 1,502 | 10,972 |
| Combined | Scalar Wasm | 65 | 2,131 | 1,888 | 4,504 |
| Combined | SIMD Wasm | 68 | 1,462 | 1,099 | 3,926 |

Each combined row represents 74 large requests after weighting. SIMD lowered mean CPU relative to scalar Wasm by 37.3% at four clients and 27.5% at eight. At eight clients, SIMD had a higher p95 than scalar Wasm. The fastest variant depends on which percentile matters. The largest packed JS sample was 24,474 µs. The measurements do not establish the cause of the slow JS requests.

The 16 KiB samples showed weighted means of 990 µs for packed JS, 642 µs for scalar Wasm, and 584 µs for SIMD. Small requests included initial calls and frequently registered zero in the whole-millisecond invocation logs. The small-input estimates are less conclusive.

## Timed requests and memory

The [four-client](../results/pixel-stage-four.json) and [eight-client](../results/pixel-stage-eight.json) runs provided 24 and 48 timed requests per variant per size. The following CPU and wall means use individual invocation logs joined by Ray ID. They exclude initial and warm-up phases. The times below are in milliseconds. Whole-millisecond logging limits CPU precision. Client time includes reading the full response.

| Clients | Variant | Mean CPU | Mean Worker wall | Client p50 | Client p95 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | Packed JS | 2.333 | 7.792 | 355 | 970 |
| 4 | Scalar Wasm | 1.833 | 8.417 | 331 | 873 |
| 4 | SIMD Wasm | 0.958 | 6.250 | 439 | 786 |
| 8 | Packed JS | 4.458 | 10.771 | 498 | 1,027 |
| 8 | Scalar Wasm | 1.417 | 7.292 | 669 | 1,007 |
| 8 | SIMD Wasm | 0.917 | 6.688 | 588 | 973 |

For 1 MiB uploads, weighted p50 / p95 isolate memory was **3.250 / 4.093 MiB** for packed JS, **2.075 / 3.294 MiB** for scalar Wasm, and **2.060 / 3.310 MiB** for SIMD. Both Wasm variants reported 65,536 bytes of linear memory on every sample. SIMD did not show a consistent memory advantage over scalar Wasm. Invocation-end isolate samples include allocations shared with other work. They do not measure peak memory per request.

## Scope and verification

On December 22, 2026, a macOS client running Node.js 24.18.0 reached DFW for every request. Each input used all six variant orders. A 500 ms pause preceded each timed large burst, outside the timer. All 450 requests matched the expected status and response bytes and had successful invocation logs. Only log and Analytics queries were repeated during ingestion. The Analytics count stabilized at 325 across both sizes. This was one location and one image distribution.

The compressed bundles were 14.85 KiB for packed JS, 26.07 KiB for scalar Wasm, and 26.19 KiB for SIMD. All three temporary Workers were removed, the original Worker names and IDs verified, and the private staging directory deleted.

See the [reproduction procedure](README.md#compare-simd-and-scalar-rgba-on-workers) and [local breakdown](../pixels.md#streaming-and-call-costs). Recompute the tables from the sanitized data with the following command.

```sh
node bench/staging/report.js --pixels bench/results/pixel-stage-{four,eight,metrics}.json
```
