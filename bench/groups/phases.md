# Where grouped Worker time goes

For the 256 KiB input and 16 overlapping ranges, the complete Wasm path averaged **1.712 ms of sampled CPU** on Cloudflare versus **5.836 ms** for one-pass Hono JS. Both ran inside the same Worker and used the same spare buffer. The 3.41× CPU ratio did not translate into a comparable client latency difference.

The best CPU optimization candidate in the local results is the generated JSON field matcher. At 256 KiB, adding matching and numeric extraction to line counting cost a median **145.3 µs** across paired rounds. The corresponding copy and Wasm call increment was **2.4 µs**, with a lower quartile below zero. To investigate end-to-end latency, measure upload time and connection reuse separately before changing the encoder.

## One Worker, six controls

All requests go to `POST /g16` on one Worker, selecting a stage by query parameter. Each request uses the same Hono framework, four-window BYOB reader, line boundary handling, and [one cleared spare](reuse.md). The probe shares one 36,800-byte Wasm module and one 64 KiB page per instance. The staged bundle was 26.58 KiB gzip.

The [fixtures](phase-inputs.js) use the [original 64-byte rows](fixtures.js) and 16 overlapping ranges. The client computes each expected result independently and compares the full padded body. The [probe](probe.js) materializes each response and adds trailing JSON whitespace to give the six stages distinct lengths from 1,024 to 1,029 bytes. This lets Analytics identify stages on the same deployment. The extra response handling applies to all six controls.

| Step | Work performed |
| --- | --- |
| read | Read the full upload and find complete windows. Sum their byte lengths and first and last bytes in JS. |
| bridge | Copy each window to linear memory, call Wasm, and read back the same sum. |
| lines | Copy each window and count records using the SIMD line scanner. |
| parsed | Also run the generated matcher and accumulate record count, match count, and sum, including values outside the ranges. |
| grouped | Run the complete Wasm reduction, merge range totals, and encode JSON in Wasm. |
| hono | Parse each row once with JSON.parse, update all ranges in JS, and emit the same report as grouped before padding. |

The partial reductions use [benchmark-only exports](phases.rt). The stages replace the preceding stage's output with their own. Differences estimate the cost of added work plus any change in output processing. They are not exclusive function timings. In particular, the grouped increment includes merging totals and encoding, and the read control includes HTTP, routing, framing, and response work. The matcher validates the fields needed by the schema and may reject a row early.

## Local workerd

Workerd 2026-12-16 ran on CPU 4 and the loopback client on CPU 7. Each of [trial one](../results/group-phases-http-one.json), [trial two](../results/group-phases-http-two.json), and [trial three](../results/group-phases-http-three.json) started one process per input size and reused one HTTP connection for all six stages. Each stage received 48 warm-ups followed by 18 measured batches. Each batch contained 256, 96, or 32 requests at 16, 256, or 1,024 KiB, respectively. The driver checked all 124,416 timed responses.

These are medians of 54 batch averages in microseconds per request. Main CPU measures the workerd main thread and wall time measures the loopback client. Within each six-round cycle every step occupies every position once and every ordered pair occurs once as neighbors within a round.

| KiB | Metric | Read | Bridge | Lines | Parsed | Grouped | Hono JS |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 | main_cpu_us | 54.95 | 53.38 | 54.32 | 63.20 | 67.97 | 114.76 |
| 16 | wall_us | 86.95 | 86.91 | 87.69 | 95.89 | 102.87 | 157.91 |
| 256 | main_cpu_us | 127.83 | 130.49 | 146.65 | 291.74 | 349.00 | 893.15 |
| 256 | wall_us | 167.48 | 166.21 | 183.00 | 330.10 | 397.35 | 969.37 |
| 1024 | main_cpu_us | 356.61 | 371.74 | 442.10 | 1012.50 | 1229.04 | 2831.24 |
| 1024 | wall_us | 407.54 | 426.17 | 493.45 | 1068.82 | 1287.87 | 2990.18 |

### Paired CPU differences

The table subtracts the earlier stage from the later one within each round before taking the median. Quartiles use nearest ranks. The 16 KiB differences are noisy, including negative values that do not establish a CPU saving.

| KiB | Difference | Median µs | p25 / p75 µs | Positive rounds |
| ---: | --- | ---: | ---: | ---: |
| 16 | bridge − read | -0.3 | -6.2 / 14.5 | 26 / 54 |
| 16 | lines − bridge | -0.4 | -9.0 / 5.8 | 25 / 54 |
| 16 | parsed − lines | 10.4 | -1.4 / 22.7 | 40 / 54 |
| 16 | grouped − parsed | 2.9 | -6.5 / 12.5 | 35 / 54 |
| 256 | bridge − read | 2.4 | -8.3 / 6.5 | 33 / 54 |
| 256 | lines − bridge | 15.5 | 11.6 / 23.1 | 49 / 54 |
| 256 | parsed − lines | 145.3 | 140.2 / 152.9 | 54 / 54 |
| 256 | grouped − parsed | 58.6 | 46.8 / 80.5 | 53 / 54 |
| 1024 | bridge − read | 14.2 | 1.8 / 28.5 | 42 / 54 |
| 1024 | lines − bridge | 61.3 | 49.8 / 79.6 | 52 / 54 |
| 1024 | parsed − lines | 572.2 | 557.1 / 597.4 | 54 / 54 |
| 1024 | grouped − parsed | 203.9 | 186.4 / 236.1 | 54 / 54 |

The 256 KiB JS median varied from 845.80 to 1,427.67 µs across the three trials. The grouped median varied from 346.51 to 380.78 µs. The paired matcher increment remained positive in all 54 rounds for both larger inputs. A change that eliminated all copying and call overhead would still leave the line scanner, field matcher, and range accounting.

## Cloudflare Workers

The same 256 KiB body and six routes ran through DFW on December 22, 2026 (US Central time). The [first four-client run](../results/group-phases-a4.json) and [first eight-client run](../results/group-phases-b8.json) were followed by [eight clients](../results/group-phases-c8.json) and [four clients](../results/group-phases-d4.json) on the same version. This reduces endpoint differences, while placement, per-instance warm-up, and upload timing can still vary.

Each run sent one initial request and six warm-ups, then six rounds of balanced bursts. All 892 requests matched the expected status and exact body and had matching invocation logs. The [Analytics samples](../results/group-phases-metrics.json) include initial and warm-up requests. CPU and isolate memory use sample interval weights. Starts count samples with positive startup CPU. The zero-start mean excludes these samples.

| Step | Samples | Starts | Mean CPU µs | Zero-start µs | CPU p50 / p95 µs | Isolate p50 / p95 MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| read | 79 | 11 | 1142.9 | 787.2 | 767 / 3604 | 3.470 / 5.727 |
| bridge | 68 | 0 | 863.9 | 863.9 | 772 / 1676 | 3.483 / 5.989 |
| lines | 72 | 0 | 1094.7 | 1094.7 | 887 / 2049 | 3.479 / 5.989 |
| parsed | 81 | 0 | 1369.2 | 1369.2 | 1164 / 2418 | 3.721 / 5.985 |
| grouped | 82 | 0 | 1711.7 | 1711.7 | 1285 / 4067 | 3.479 / 4.238 |
| hono | 135 | 0 | 5835.7 | 5835.7 | 3671 / 14662 | 3.705 / 5.721 |

The 517 samples cover different subsets of invocations. All recorded starts were on the read control, which received the initial request. Among samples with zero recorded startup CPU, the mean rose from 787.2 µs for read to 863.9 µs for bridge, 1,094.7 µs for lines, 1,369.2 µs for parsed, and 1,711.7 µs for grouped. These are independent samples. The larger grouping increment here includes output production. Use the local paired trial to isolate smaller differences. All stages share the same isolate state within an instance, so these memory readings cannot establish standalone memory savings.

### Client and Worker timing

All values are p50 / p95 in milliseconds across 48 timed requests per step at four clients and 96 at eight. The client starts just before Fetch. Headers measures time until Fetch resolves. Body measures the remaining time to consume the response as text. Each percentile uses nearest ranks on individual measurements. Worker wall time comes from the joined invocation log and has whole-millisecond resolution.

| Clients | Step | Total | Headers | Body | Worker wall |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | read | 159.992 / 368.272 | 159.533 / 367.971 | 0.351 / 0.606 | 3.000 / 6.000 |
| 4 | bridge | 170.042 / 352.274 | 169.695 / 352.095 | 0.296 / 0.569 | 3.000 / 5.000 |
| 4 | lines | 167.736 / 363.429 | 167.327 / 362.992 | 0.285 / 0.514 | 3.000 / 5.000 |
| 4 | parsed | 171.013 / 369.250 | 170.685 / 369.035 | 0.271 / 0.538 | 3.000 / 5.000 |
| 4 | grouped | 168.095 / 366.950 | 167.710 / 366.656 | 0.265 / 0.531 | 3.000 / 7.000 |
| 4 | hono | 174.970 / 372.481 | 174.046 / 372.210 | 0.331 / 0.619 | 7.000 / 17.000 |
| 8 | read | 201.993 / 465.404 | 201.631 / 464.966 | 0.391 / 0.729 | 2.000 / 6.000 |
| 8 | bridge | 201.824 / 406.046 | 201.486 / 405.587 | 0.389 / 0.765 | 2.000 / 4.000 |
| 8 | lines | 200.544 / 413.185 | 200.209 / 412.739 | 0.389 / 0.581 | 3.000 / 4.000 |
| 8 | parsed | 202.585 / 402.896 | 202.191 / 402.549 | 0.341 / 0.550 | 3.000 / 6.000 |
| 8 | grouped | 204.358 / 409.258 | 204.020 / 408.892 | 0.337 / 0.489 | 3.000 / 6.000 |
| 8 | hono | 207.372 / 410.556 | 207.010 / 410.105 | 0.383 / 0.602 | 6.000 / 15.000 |

At eight clients, grouped and JS total p95 differed by only 1.30 ms in the pooled results. In the first eight-client run grouped p95 was 425.079 ms against 422.256 ms for JS. In the second it was 348.431 ms against 373.503 ms. Both runs used the same deployed version. The ordering changed at four clients too. This trial cannot establish a consistent client p95 winner.

For both complete implementations, post-header consumption p95 stayed below 0.7 ms. Most elapsed time accrued before response headers, even for the read control. That interval includes upload, connection and scheduling delays, and Worker execution. These measurements cannot assign the remaining time to a specific network component. Adding or subtracting percentiles from different columns would also lose the request pairing.

### What a 10× target would require

At 256 KiB a tenth of the Hono JS local CPU median is about 89 µs. The read control alone used about 128 µs. At 1 MiB the corresponding values were 283 and 357 µs. Even a hypothetical cost-free matcher and reduction would leave the current read control above that budget. This is a comparison with the measured harness, including its diagnostic response work. A different transport or workload could change the budget.

## Reproduce

Follow the [grouped example setup](../../examples/groups/README.md#run-the-example). Choose available Linux CPUs. Each local run writes `build/group-phases-http.json`. Keep separate copies for repeated trials.

```sh
npm run test:groups
ROUNDS=18 WORKERD_CPUS=4 taskset -c 7 npm run bench:groups:phases
node bench/groups/phase-report.js
node bench/staging/report.js --group-phases bench/results/group-phases-{a4,b8,c8,d4,metrics}.json
```

The last two commands read the saved results offline. Follow the [single-origin staging instructions](../staging/README.md#measure-grouped-request-stages-on-one-origin) to run a new trial. The temporary Worker and private files were removed and the original Worker list was verified.
