# Grouped output and memory use

For a 256 KiB upload and 16 overlapping groups, reusing typed totals and encoding JSON in Wasm reduced median V8 allocation per request by **42.6%** relative to the original single-pass Worker. On Cloudflare the new version used **55.4% less sampled mean CPU than Hono JS** and 3.1% more than the original Wasm version. The largest CPU ratio against JS in this trial was 2.77×.

Keep the [new adapter](../../examples/groups/README.md#try-wasm-json-output) opt-in. Its pooled isolate memory p95 fell below JS, but JS had the lowest p95 at eight clients. The two concurrency levels ran in sequence. The [buffer reuse follow-up](reuse.md) repeats both orders on fresh deployments and records how often an upload receives a cleared buffer.

## What changed

All four variants use Hono, the same [input rows](fixtures.js), the same line framing and identical responses. Each parses qualifying fields in a single pass. The [original study](README.md) describes the overlapping ranges. This trial keeps the parsing strategy fixed across the three Wasm variants.

| Variant | Aggregation | JSON output | Gzip with staging gate |
| --- | --- | --- | ---: |
| hono | JS JSON.parse and per-window totals | JS strings | 14.15 KiB |
| combined | Wasm with JS objects and BigInt sums | JS strings | 25.88 KiB |
| packed | Same Wasm with reusable 32-bit words | JS strings, BigInt only for wide integers | 26.15 KiB |
| output | Same typed totals | Rattle encoder and a copy of the output bytes | 26.79 KiB |

The combined and packed Workers use the same 48,371-byte module. Adding the encoder brings it to 51,237 bytes. All sampled Wasm invocations reported 65,536 bytes of linear memory. The encoding path reuses input space after the last window. Each concurrent request owns its own totals, and a delayed consumer can read a response after the next request finishes.

## Cloudflare Workers

On December 22, 2026, all 808 DFW requests matched the expected status and response bytes and had matching invocation logs. The [four-client run](../results/group-output-stage-four.json) and [eight-client run](../results/group-output-stage-eight.json) used four rounds each. Every variant occupied each position once per input. The first group count changed each round. There were 40 initial and warm-up requests and 768 timed requests.

The [646 Analytics samples](../results/group-output-stage-metrics.json) include startup and warm-up traffic. CPU and isolate memory use sample interval weights and nearest ranks. The sample counts are unweighted. Response lengths distinguish the four inputs. Zero-start means include only samples with zero recorded startup CPU. Client times include the upload and full response and use 48 timed requests per row.

| Input | Variant | Samples | Mean CPU µs | Zero-start mean µs | CPU p50 / p95 µs | Isolate p50 / p95 MiB | Client p50 / p95 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2-groups-256KiB | hono | 43 | 3344.5 | 2458.2 | 2375 / 8563 | 3.498 / 6.241 | 202.8 / 394.2 |
| 2-groups-256KiB | combined | 39 | 2055.9 | 1395.2 | 1467 / 6360 | 3.430 / 7.009 | 276.1 / 471.0 |
| 2-groups-256KiB | packed | 38 | 2327.1 | 1474.3 | 1479 / 6732 | 2.936 / 5.281 | 220.2 / 369.4 |
| 2-groups-256KiB | output | 46 | 2423.3 | 1409.5 | 1536 / 8957 | 2.570 / 4.303 | 199.6 / 401.5 |
| 4-groups-256KiB | hono | 45 | 4188.7 | 4188.7 | 2331 / 13504 | 3.496 / 6.117 | 217.0 / 417.7 |
| 4-groups-256KiB | combined | 38 | 1565.2 | 1565.2 | 1517 / 2970 | 3.553 / 6.515 | 288.0 / 405.0 |
| 4-groups-256KiB | packed | 37 | 1551.5 | 1551.5 | 1276 / 2555 | 3.059 / 5.281 | 210.1 / 371.4 |
| 4-groups-256KiB | output | 42 | 1514.8 | 1514.8 | 1287 / 3094 | 2.817 / 5.046 | 213.7 / 492.0 |
| 8-groups-256KiB | hono | 42 | 3234.6 | 3234.6 | 2460 / 10068 | 3.373 / 5.867 | 204.1 / 404.1 |
| 8-groups-256KiB | combined | 38 | 1537.4 | 1537.4 | 1322 / 2646 | 2.933 / 7.997 | 283.3 / 414.5 |
| 8-groups-256KiB | packed | 39 | 1514.8 | 1514.8 | 1257 / 2761 | 2.811 / 5.774 | 214.9 / 376.0 |
| 8-groups-256KiB | output | 42 | 1467.9 | 1467.9 | 1335 / 2371 | 2.694 / 4.798 | 212.3 / 397.9 |
| 16-groups-256KiB | hono | 39 | 3518.7 | 3518.7 | 2625 / 6254 | 3.370 / 5.868 | 208.8 / 420.7 |
| 16-groups-256KiB | combined | 35 | 1521.5 | 1521.5 | 1485 / 2608 | 4.046 / 6.639 | 280.8 / 403.2 |
| 16-groups-256KiB | packed | 39 | 1738.9 | 1738.9 | 1702 / 2618 | 2.813 / 5.281 | 201.3 / 373.2 |
| 16-groups-256KiB | output | 44 | 1569.2 | 1569.2 | 1415 / 2613 | 2.818 / 4.922 | 195.2 / 384.6 |

All observed starts were on the two-group input. The output Worker had 10 samples with recorded startup CPU, compared with six for combined. For that input, the 17.9% increase in mean CPU over combined shrank to 1.0% after filtering out starts. At 16 groups the JS-to-output mean CPU ratios were 2.25× at four clients and 2.24× at eight. Client p95 varied across workloads. At four groups it was 492.0 ms for output and 417.7 ms for JS.

### Isolate memory by run

Each cell shows p50 / p95 in MiB across all group counts. The pooled column uses all samples together. Isolate memory includes concurrent work and sampling can miss peaks.

| Variant | Four clients | Eight clients | Pooled |
| --- | ---: | ---: | ---: |
| hono | 3.620 / 6.241 | 3.496 / 3.744 | 3.497 / 5.992 |
| combined | 3.307 / 5.402 | 3.676 / 7.255 | 3.553 / 6.762 |
| packed | 3.182 / 6.143 | 2.813 / 5.158 | 2.813 / 5.651 |
| output | 2.818 / 3.807 | 2.817 / 5.049 | 2.817 / 4.799 |

One combined sample had a timestamp of 17:54:08 UTC, 12 ms past the eight-client end time. The per-run report explicitly allows 12 ms of clock skew. Runs were over 23 seconds apart and each sample matched exactly one run. Pooled results use the original samples without time filtering. All four temporary Workers and the private trial directory were removed. The original Worker list was verified.

## Local V8 allocations

The [Node.js driver](heap.js) measures changes in [V8's cumulative total_allocated_bytes counter](https://nodejs.org/api/v8.html#v8getheapstatistics) with Node.js 26.13.1. The table shows the median of 12 batch averages in KiB per request after four warm-up rounds, with 128 requests per variant and input per round. The order rotates each round. The [raw batches](../results/group-output-heap.json) cover 24,576 measured requests.

The interval includes synthetic request setup, a transferring BYOB reader, the Worker, response consumption, and byte checks. Input and expected bytes are prepared in advance. The counter measures allocation activity on the V8 heap. External backing stores, retained memory, and peak isolate memory require separate measurements. A byte response can move storage outside the heap.

| Input | Hono JS | Combined | Packed | Output | Output vs. combined |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2-groups-256KiB | 623.43 | 24.23 | 22.28 | 21.97 | -9.3% |
| 4-groups-256KiB | 623.89 | 25.43 | 22.42 | 21.01 | -17.3% |
| 8-groups-256KiB | 623.25 | 28.76 | 23.56 | 19.88 | -30.9% |
| 16-groups-256KiB | 659.20 | 34.75 | 26.85 | 19.93 | -42.6% |

At 16 groups, changing just the accumulator and JS renderer saved 7.90 KiB per request. Moving JSON encoding into Wasm saved another 6.92 KiB. This split depends on the group count and the length of the response.

## Local workerd

Workerd 2026-12-16 ran on CPU 4 and the loopback driver on CPU 7. Each of 12 rounds rotated variant order and used a fresh process per variant and input. Each process served 48 warm-ups and then 256, 64, or 32 measured requests for 16 KiB, 256 KiB, or 1 MiB respectively. The driver checked all 67,584 measured responses. See the [raw samples and module hashes](../results/group-output-http.json).

Both columns list medians in the order **hono / combined / packed / output**. Main-thread CPU is per request. Peak RSS covers the whole process, including the runtime.

| Input | Main-thread CPU µs | Peak RSS MiB |
| --- | ---: | ---: |
| 2-groups-16KiB | 93.55 / 60.12 / 61.71 / 60.78 | 77.82 / 79.58 / 80.21 / 80.76 |
| 4-groups-16KiB | 93.34 / 62.57 / 65.59 / 66.30 | 77.25 / 80.20 / 79.94 / 80.77 |
| 8-groups-16KiB | 101.52 / 68.75 / 73.10 / 70.38 | 77.31 / 79.29 / 80.44 / 80.99 |
| 16-groups-16KiB | 105.59 / 65.85 / 65.24 / 70.55 | 77.07 / 78.86 / 79.54 / 81.11 |
| 2-groups-256KiB | 695.65 / 313.40 / 317.89 / 319.18 | 78.25 / 85.63 / 85.85 / 87.33 |
| 4-groups-256KiB | 721.04 / 315.70 / 319.10 / 325.38 | 78.48 / 85.53 / 85.87 / 87.57 |
| 8-groups-256KiB | 818.03 / 339.52 / 350.42 / 344.67 | 81.04 / 83.83 / 86.03 / 86.55 |
| 16-groups-256KiB | 760.47 / 358.21 / 360.55 / 366.65 | 78.76 / 83.40 / 84.09 / 87.11 |
| 2-groups-1MiB | 2,538.52 / 1,047.37 / 1,059.12 / 1,045.73 | 87.26 / 83.01 / 83.58 / 84.31 |
| 4-groups-1MiB | 2,708.45 / 1,057.86 / 1,068.05 / 1,077.14 | 91.14 / 83.53 / 83.47 / 84.38 |
| 8-groups-1MiB | 2,594.47 / 1,120.10 / 1,120.91 / 1,125.37 | 87.15 / 82.92 / 85.25 / 86.26 |
| 16-groups-1MiB | 3,105.64 / 1,241.20 / 1,240.10 / 1,253.46 | 91.51 / 84.10 / 85.59 / 86.54 |

At 16 groups and 256 KiB, the output version used 2.36% more main-thread CPU than combined. Its median peak RSS was 3.71 MiB higher. The large reduction in heap allocation alone does not predict a smaller process. At 1 MiB all three Wasm variants had lower median peak RSS than JS at every group count.

## Reproduce

Follow the [grouped example setup](../../examples/groups/README.md#run-the-example). Use a Node.js build that exposes the V8 allocation counter and choose two available Linux CPUs.

```sh
npm run test:groups
ROUNDS=12 WORKERD_CPUS=4 taskset -c 7 npm run bench:groups:output
node bench/staging/report.js --group-output --clock-skew-ms=12 bench/results/group-output-stage-{four,eight,metrics}.json
```

The local benchmarks write `build/group-output-heap.json` and `build/group-output-http.json`. The final command reads the recorded trials offline. For a new comparison, follow the [staging instructions](../staging/README.md#compare-grouped-output) and start with the default clock tolerance.
