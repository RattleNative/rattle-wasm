# Specializing JSON Lines aggregation

This study used the [hand-written matcher](https://github.com/RattleNative/rattle-wasm/blob/5f6f10e/examples/events/schema.rt). See the [generated matcher study](reports.md) for the current code.

The event matcher reads compact, flat ASCII records in one pass. It checks the first root `ok` and accumulates the first root `value` while validating its digits. A malformed row and a rejected row both count once and add nothing. This lets the matcher stop as soon as a row cannot qualify. Every contributing row must pass validation through its last byte.

The [general scanner](../../examples/json/scan.rt) remains the fallback and the control. The control build sends every row to that scanner and shares the same line splitting, ABI, and streaming adapter. Field selection always uses the general scanner.

## Cloudflare Workers

The two temporary Workers served **984 verified requests** through DFW on December 20, 2026 (US Central time). The [four-client](../results/schema-four.json) and [eight-client](../results/schema-eight.json) samples contain 960 timed requests and 24 initial or warm-up requests. All outcomes were successful, including the expected HTTP 400 responses. The comparison uses the [staging protocol](../staging/README.md) and the same streaming reader on Hono and Wasm. Both Workers were removed after collection.

The 1 MiB workload carries 16,384 JSON lines, half matching. Each pair shows Hono followed by specialized Wasm. All times are milliseconds. Worker timing comes from the invocation log matched to each request by Ray ID. The client measured through the last response byte.

| Concurrency | Timed per Worker | Mean CPU | CPU p95 | Worker wall p95 | Client p50 | Client p95 |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 32 | 8.59 / 2.03 | 16 / 4 | 30 / 23 | 326.8 / 313.9 | 904.1 / 941.3 |
| 8 | 64 | 6.88 / 2.22 | 11 / 4 | 25 / 13 | 563.2 / 456.2 | 914.8 / 1075.3 |

Wasm used **76.4% and 67.7% less reported mean CPU** respectively. Client p95 increased at both concurrency levels despite lower Worker wall p95. The sample size and a single network location limit conclusions about tail latency. [Invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) round durations down to whole milliseconds. These measurements cannot establish exact billing or a tenfold end-to-end improvement.

### Higher-resolution cross-check

[Workers Analytics samples](../results/schema-metrics.json) report microseconds. Each scenario has a unique combination of HTTP status and response byte count. The [report](../staging/sampled.js) uses that combination to identify the scenario and weights each CPU observation by its sampling interval. This estimate pools both client counts and includes warm-ups. The rates can differ from the per-request figures above.

| Workload | Hono / Wasm samples | Hono mean CPU µs | Wasm mean CPU µs |
| --- | ---: | ---: | ---: |
| Invalid document suffix | 51 / 49 | 664 | 621 |
| Return an array | 36 / 38 | 564 | 534 |
| Malformed rows | 37 / 25 | 794 | 545 |
| 16 KiB JSON Lines | 41 / 36 | 598 | 541 |
| 1 MiB JSON Lines | 88 / 82 | 8,129 | 2,488 |

For 1 MiB, the two estimates agree on the direction and approximate size of the CPU savings. The first two workloads use the unchanged field selector. Their differences illustrate variability between deployments.

| Worker | Samples | Isolate memory p50 / p95 | Linear memory | Observed starts | Startup CPU p50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hono | 253 | 3.315 / 5.339 MiB | 0 | 6 | 6.133 ms |
| Wasm | 230 | 2.781 / 5.003 MiB | 64 KiB | 6 | 5.418 ms |

These memory figures cover the shared isolate at invocation end across all scenarios. In the [previous experiment](../staging/README.md) Wasm had higher memory p95. Treat memory and startup differences as provisional. The gated Wasm upload grew from 9.02 to 9.57 KiB gzip, versus 13.44 KiB for Hono.

## Local HTTP control

Median MiB/s over eight rounds in [local workerd](stream.md). The [driver](../stream.py) rotates launch order and checks every status and response byte. Each size and implementation starts in a fresh process per round. The two Wasm configurations differ only in the embedded module. On this workload, specialization increased throughput by **2.64–2.73×** over generic Wasm for 1–32 MiB. See the [HTTP samples](../results/schema-http.json).

| Upload | Hono | Plain JS | Generic Wasm | Specialized Wasm |
| --- | ---: | ---: | ---: | ---: |
| 16 KiB | 122.9 | 117.8 | 122.8 | 161.2 |
| 1 MiB | 276.5 | 305.6 | 349.9 | 923.0 |
| 8 MiB | 320.0 | 320.6 | 366.8 | 973.7 |
| 32 MiB | 312.8 | 328.2 | 363.6 | 993.8 |

## Local kernel and copy costs

The [Node.js driver](schema.js) times synchronous aggregation, including the input copy and result reads. It separately times a bulk copy of the same input into a Wasm page. On the staging block, the isolated copy took 68 ns versus 6,032 ns for the full call. The ratio is about 1.1%. This measures a warm, repeated buffer. It excludes stream reads, allocation, network I/O, and request scheduling.

Speedups use the median time of the control divided by the specialized time. Each [sample](../results/schema-kernels.json) averages 256 calls or 8,192 isolated copies. There are four warm-up rounds and twelve measured rounds with rotating order.

| Case | vs. generic Wasm | vs. JS |
| --- | ---: | ---: |
| Short rows | 7.38× | 10.52× |
| No matches | 15.15× | 21.24× |
| Half match | 5.90× | 8.14× |
| All match | 3.79× | 4.87× |
| Invalid rows | 3.33× | 12.01× |
| Nested readings | 1.64× | 3.54× |
| Staging 16 KiB | 5.37× | 7.70× |
| Reversed keys | 4.94× | 6.84× |
| Spaced keys and values | 4.86× | 7.09× |
| Escaped key | 0.96× | 1.12× |
| Nested matches | 0.90× | 1.24× |
| Long string | 0.90× | 1.92× |

Early rejection explains the largest gains. When every row needs the fallback, the extra inspection cost 4.0% on escaped keys, 11.6% on nested matches, and 11.2% on long strings. The [JS control limitations](README.md#what-the-controls-cover) still apply.

## Reproduce

Use the [event Worker setup](../../examples/events/README.md) with Linux procfs, Python 3, and Node.js. Run `npm run bench:schema` for default settings. The recorded local commands used a shared AMD Ryzen AI Max+ 395 with Node.js 26.13.1 and workerd 2026-12-16.

```sh
npm run build:events
bash tools/json.sh --events-generic
taskset -c 6 node bench/events/schema.js
WORKERD_CPUS=4-7 ROUNDS=8 taskset -c 8-15 python3 bench/stream.py --schema
node bench/staging/report.js bench/results/schema-{four,eight,metrics}.json
```

The last command reads checked-in samples offline. Use the [staging procedure](../staging/README.md#run-another-comparison) for a new deployment.
