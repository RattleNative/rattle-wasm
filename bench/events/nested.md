# Nested JSON Lines reports

On the [previously slow array fixture](stats.md#local-scan-costs), the revised Wasm matcher processed 256 rows in **13.36 µs**. The previous matcher took 68.18 µs and JavaScript took 51.57 µs in the same local run. On Cloudflare, the revised Worker used **53% to 68% less mean CPU time than Hono** for 1 MiB uploads with mixed nested fields. End-to-end latency varied by concurrency.

## Where the work went

The [root matcher](../../examples/events/schema.rt) saves the predicate mask and measurement at the start of each member. For an unrelated container, it checks up to 32 bytes for a compact array or object of unsigned integers and plain strings. A possible closing delimiter still needs structural validation. For more complex containers, the [indexed scanner](../../examples/json/scan.rt) validates just that value and returns the end offset. The matcher can then apply the next root predicate directly, even if the nested field came first.

For other unsupported syntax, including escaped keys, the indexed scanner resumes at the current member. It keeps the previous fields, reserves the root stack slot, and requires a key after a comma. It can still reject the entire record. The [schema tests](../../test/schema.test.js) and [report tests](../../test/reports.test.js) cover partial numbers, duplicate keys, invalid UTF-8, truncation, depth limits, and SIMD boundaries.

## Local results

Each cell is the median time in microseconds per batch on Node.js 26.13.1. The pinned baseline uses the [previous scanner and matcher](https://github.com/RattleNative/rattle-wasm/tree/8cbf701). All three Wasm builds have the same seven report declarations. The general scanner bypasses specialization. The [JavaScript control](stats.js) uses JSON.parse and computes the same statistics in one pass. All fixtures have valid UTF-8, unique keys, and canonical integer tokens.

| Fixture | Rows | Previous Wasm | General Wasm | JavaScript | Revised Wasm | Previous / revised |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat, half match | 256 | 8.49 | 48.65 | 38.85 | 8.48 | 1.00× |
| Flat, all match | 256 | 9.66 | 45.93 | 34.52 | 9.67 | 1.00× |
| Flat, none match | 256 | 4.00 | 33.22 | 34.91 | 4.00 | 1.00× |
| Array last | 256 | 68.18 | 55.94 | 51.57 | 13.36 | 5.10× |
| Mixed nested, 16 KiB | 256 | 69.56 | 61.30 | 64.02 | 16.92 | 4.11× |
| Array first | 256 | 63.84 | 60.95 | 57.98 | 13.84 | 4.61× |
| Object in the middle | 256 | 76.05 | 69.98 | 68.26 | 16.34 | 4.65× |
| Object containing an array of objects | 256 | 80.34 | 67.37 | 81.40 | 31.52 | 2.55× |
| 32-integer array | 160 | 49.25 | 42.97 | 62.55 | 20.14 | 2.45× |
| UTF-8 key and value | 256 | 65.60 | 54.79 | 59.43 | 25.09 | 2.61× |

The three flat controls changed by less than 0.2% in this run. The specialized module grew from 60,564 to 66,323 bytes. Its linear memory stayed at one 64 KiB page. The [driver](stats-bench.js) rotates implementation order, checks full results before timing, and checks a running total during timing. The [raw data](../results/nested-bench.json) contains 20 rounds of 256 calls after four warm-up rounds. Times include copying the input into Wasm or decoding UTF-8 in JavaScript. They exclude streaming, routing, and HTTP.

## Cloudflare results

On December 20, 2026 (US Central), two temporary Workers served **396 verified requests** through DFW. The [Hono handler](hono-stats.js) and [reports Worker](../../examples/reports/worker.js) used the same stream reader and staging gate. Both handled `POST /http/latency`. Only the revised Wasm and Hono Workers were deployed. The comparison with the previous Wasm matcher ran locally.

Every row qualified. The [fixture](../staging/stats.js) repeats four 64-byte lines with an array first, an object between predicates, an array last, and an array containing an object. A 1 MiB upload contains 16,384 rows. Each implementation received one initial call, one warm-up per input, and eight rounds of timed bursts for each client count. The client checked the exact response body and status, and the collector matched every request to a successful invocation log.

### Timed 1 MiB uploads

Times are milliseconds, with p50 / p95 in paired cells. Each variant received 32 timed uploads at four clients and 64 at eight.

| Clients | Worker | Client latency | Worker wall | Worker CPU | Mean CPU |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | Hono | 338.6 / 594.6 | 18 / 29 | 9 / 16 | 10.47 |
| 4 | Wasm | 395.5 / 728.2 | 9 / 13 | 3 / 5 | 3.38 |
| 8 | Hono | 703.4 / 1024.0 | 16 / 30 | 8 / 17 | 9.06 |
| 8 | Wasm | 640.9 / 842.7 | 10 / 21 | 4 / 7 | 4.28 |

Wasm reduced mean CPU by 67.8% at four clients and 52.8% at eight, based on the integer millisecond log observations. Worker wall time fell in both runs. Client latency rose at four clients and fell at eight. The client ran on one macOS machine with Node.js 24.18.0. This trial cannot establish a consistent latency advantage across locations. For 16 KiB requests, CPU p50 was zero for both Workers at both concurrency levels.

### Analytics samples

The [297 samples](../results/nested-metrics.json) cover both runs, including initial and warm-up requests. Mean CPU and memory percentiles use `sampleInterval` weights. Successful response lengths distinguish the two upload sizes. These measurements have a different resolution and population from the timed log observations.

| Worker | Samples | 16 KiB mean CPU | 1 MiB mean CPU | Isolate memory p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| Hono | 149 | 1,007.6 µs (57) | 9,984.5 µs (92) | 3.374 / 6.215 MiB |
| Wasm | 148 | 756.9 µs (56) | 4,562.7 µs (92) | 2.117 / 3.578 MiB |

Wasm used about 37% less memory at p50 and 42% less at p95. The samples capture shared isolate memory at invocation end. They cannot measure peak memory per request. The gated bundles compressed to 15.25 KiB for Wasm and 13.26 KiB for Hono. Both temporary deployments and the private staging files were removed.

## Reproduce

Follow the [report setup](../../examples/reports/README.md#run-locally). The local run used a shared AMD Ryzen AI Max+ 395 with CPU affinity. Keep the baseline Git commit available. The second command recomputes the Cloudflare summary from the sanitized [four-client](../results/nested-four.json), [eight-client](../results/nested-eight.json), and [Analytics](../results/nested-metrics.json) results.

```sh
taskset -c 6 npm run bench:nested
node bench/staging/report.js --nested bench/results/nested-{four,eight,metrics}.json
```

For a new deployment follow the [staging procedure](../staging/README.md#run-another-comparison) with `npm run bundle:stats`. Use `node run.mjs 4 --nested` and `node run.mjs 8 --nested` for the client runs. Keep the same collection and cleanup steps.
