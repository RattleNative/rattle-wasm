# One-pass latency statistics

This trial used [8cbf701](https://github.com/RattleNative/rattle-wasm/tree/8cbf701). See the [nested upload trial](nested.md) for the revised scanner.

The [latency report](../../examples/reports/latency.rt) computes count, sum, minimum, and maximum in one scan. On Cloudflare, the Wasm Worker used **54% to 58% less mean CPU time** than the single-pass Hono control on 1 MiB uploads. Client latency changed direction between runs. Locally the specialized matcher won on flat records, while JavaScript was faster on the nested fixture.

## Cloudflare Workers

On December 20, 2026 (US Central time), two temporary Workers served 396 verified requests through DFW. Both handled `POST /http/latency` using the same [stream reader](../../examples/events/stream.js), [staging gate](../staging/gate.js), and [fixtures](../staging/stats.js). Every group of four 64-byte records contains two valid measurements, one cache hit, and one unsuccessful response. Both implementations scan each window once.

The [Hono Worker](hono-stats.js) runs [JSON.parse and a typed filter](stats.js). The [reports Worker](../../examples/reports/worker.js) loads all seven compiled rules from one module, selecting only the latency rule for each measured request. The fixtures have valid UTF-8, unique keys, and canonical integer tokens. Outside these fixtures, JSON.parse can change the handling of duplicate keys and numeric spelling.

### Timed uploads of 1 MiB

Times are milliseconds. Paired values show p50 / p95. Each variant received 32 timed requests with four clients and 64 with eight clients. The client recorded the time to the last response byte. Workers Logs supplied CPU and wall times for every request.

| Clients | Worker | Client latency | Worker wall | Worker CPU | Mean CPU |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | Hono | 467.3 / 857.8 | 14 / 23 | 6 / 11 | 6.41 |
| 4 | Wasm | 682.8 / 2494.6 | 8 / 17 | 2 / 5 | 2.72 |
| 8 | Hono | 683.5 / 1030.1 | 13 / 26 | 5 / 13 | 6.42 |
| 8 | Wasm | 427.9 / 816.7 | 9 / 15 | 3 / 5 | 2.95 |

The four-client Wasm run had a high client p95 despite a lower Worker wall p95. The data cannot isolate the cause of the delay outside Worker execution. This single-location trial does not establish a consistent end-to-end latency improvement. The reported CPU savings use the unrounded sums of the integer millisecond log observations. The timing resolution limits precise estimates.

### Timed uploads of 16 KiB

The CPU p50 was zero in all four groups. With four clients, median client latency was 49.2 ms for Hono and 66.1 ms for Wasm. With eight clients it was 111.0 ms for Hono and 78.7 ms for Wasm. The small response times in Workers Logs make the higher-resolution Analytics samples useful here.

### Sampled CPU and memory

The [302 Analytics samples](../results/stats-metrics.json) include initial, warm-up, and timed requests at both concurrency levels. We weighted observations by `sampleInterval` and grouped successful responses by their unique byte lengths to estimate mean CPU time. The 16 KiB means include initial calls. Workers Logs and Analytics cover different populations at different resolutions.

| Worker | Samples | 16 KiB mean CPU | 1 MiB mean CPU | Isolate memory p50 / p95 | Linear memory |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hono | 147 | 812.1 µs (58) | 6,964.5 µs (89) | 3.498 / 4.558 MiB | 0 |
| Wasm | 155 | 746.0 µs (60) | 3,373.2 µs (95) | 1.865 / 2.582 MiB | 64 KiB |

Isolate memory was about 47% lower at p50 and 43% lower at p95 for Wasm. The observations measure shared isolate memory at invocation end. Peak memory within each request remains unknown. Both implementations use one 32,457-byte JS window per upload. The Wasm module was 60,564 bytes. The gated deployment bundles compressed to 13.70 KiB for Wasm and 13.26 KiB for Hono.

### Reproduce the comparison

The client used Node.js 24.18.0 on macOS. Each deployment received one initial request and one warm-up per input before eight rounds of bursts at each concurrency. The variant order reversed every round. We checked status and exact response bytes and joined all invocation logs by Ray ID. Both temporary Workers and the private staging files were removed.

Recompute the tables from the sanitized [four-client](../results/stats-four.json), [eight-client](../results/stats-eight.json), and [Analytics](../results/stats-metrics.json) results.

```sh
node bench/staging/report.js --stats bench/results/stats-{four,eight,metrics}.json
```

For a new deployment follow the [staging procedure](../staging/README.md#run-another-comparison). Build with `npm run bundle:stats` and invoke the two client runs with `node run.mjs 4 --stats` and `node run.mjs 8 --stats`. Use the same collector, Analytics query, and cleanup steps. Pass `--stats` to the report script to select the correct response sizes.

## Local scan costs

Run `taskset -c 6 npm run bench:stats` from the repository root with the [reports setup](../../examples/reports/README.md#run-locally). The [driver](stats-bench.js) uses one module with the stats declaration, three [scalar controls](scalars), and the [existing maximum](../../examples/reports/slowest.rt). It compares the same result fields for each implementation. The four-call version checks for a valid duration in its count predicate. The three-call version reuses the sum's match count. Each Wasm call copies its input and reads its result. JavaScript decodes UTF-8 and parses each row once.

Median microseconds per batch of 256 records on a shared AMD Ryzen AI Max+ 395 with Node.js 26.13.1 follow. These measurements exclude HTTP and streaming.

| Input | One Wasm scan | Three Wasm scans | Four Wasm scans | JavaScript |
| --- | ---: | ---: | ---: | ---: |
| Staging 16 KiB, half match | 8.51 | 24.10 | 37.00 | 40.34 |
| Flat, all match | 9.64 | 27.18 | 41.77 | 35.05 |
| Flat, none match | 3.97 | 11.07 | 17.46 | 35.19 |
| Nested, all match | 68.92 | 192.38 | 260.45 | 50.88 |

For the staging fixture, the four-scan and three-scan versions took 4.35× and 2.83× as long as the combined report. On nested records, the matcher reaches an array after reading the requested fields and restarts with the general scanner. This cost made one Wasm pass about 35% slower than JavaScript on that fixture.

The [raw measurements](../results/stats-bench.json) contain 20 rounds of 256 calls per implementation after four warm-up rounds. The driver rotates execution order, checks complete outputs before timing, and verifies a checksum for every round.
