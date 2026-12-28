# When does Wasm help an edge application?

The [identical JSON follow-up](fast.md) measures SIMD parsing and fused JSON output on the same three operations. The [single-origin experiment](shared.md) rotates four implementations across the same connections and tests all six field orders.

**Use the large-batch path for analytics. Keep small JSON requests simple.** The [three example routes](../../examples/edge/README.md) share a Hono adapter and a generated compact producer. Four independent Workers separate the cost of changing runtimes from the cost of changing request formats.

- **API gateway and webhook.** Switching from JS JSON to Wasm compact won only five of 12 paired latency rotations on each workload. The CPU ratio crossed 1 in both directions across runs. These small requests give little reason to change an existing wire contract for speed.
- **Analytics with existing JSON Lines.** At 16,384 records, JS used 2.24× the Worker CPU of Wasm on identical bytes. Their client medians differed by less than 6 ms and each won six rotations. The CPU saving is useful even when upload time dominates.
- **Analytics with controlled producers.** Compact reduced the largest request from 618,864 to 67,652 bytes. Both compact implementations beat JS JSON in all 12 latency rotations. Wasm compact used 55% less sampled mean Worker CPU than JS compact, but their client medians were close at 92.98 and 95.13 ms. JS compact had the lower p95. The combined JS JSON to Wasm compact CPU ratio reached 8.22× overall and exceeded 10× in one of four runs.
- **Memory.** On the largest case, sampled isolate memory p50 fell from 3.38 MiB for JS JSON to 1.72 MiB for Wasm compact. With the same compact input, JS measured 1.90 MiB. These observations include retained memory from other cases on the same Worker. They do not measure allocation per request.

The local and cloud CPU rankings differ on the largest compact case. With one local client, JS compact took 458.5 µs of workerd main-thread CPU versus 627.7 µs for Wasm compact. On Cloudflare the sampled means were 2,653.5 and 1,181.9 µs. These measurements cover different runtimes, scheduling, and accounting. The experiment does not identify the cause of the reversal.

## Cloudflare Workers

Each client distribution contains 72 timed requests. Bytes exclude headers. Producer CPU is the median thread CPU for fresh encoding in microseconds. Worker CPU is the weighted mean in microseconds from Analytics. Memory is the sampled isolate reading in MiB. Client time in milliseconds includes encoding, upload, and the complete response.

| Workload | Arm | Bytes | Producer µs | Samples | Worker µs | Memory p50 / p95 | Time p50 / p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gateway | JS JSON | 40 | 34 | 48 | 684.9 | 3.39 / 3.65 | 31.83 / 54.36 |
| Gateway | Wasm JSON | 40 | 33.5 | 48 | 644.3 | 1.75 / 2.21 | 31.23 / 52.59 |
| Gateway | JS compact | 4 | 28.5 | 41 | 667.5 | 1.89 / 2.17 | 34.12 / 57.66 |
| Gateway | Wasm compact | 4 | 30 | 36 | 594.1 | 1.55 / 2.03 | 31.81 / 50.31 |
| Webhook | JS JSON | 2,758 | 61.5 | 40 | 693.8 | 3.39 / 3.64 | 34.27 / 68.76 |
| Webhook | Wasm JSON | 2,758 | 64.5 | 50 | 696.6 | 1.75 / 2.21 | 32.71 / 55.19 |
| Webhook | JS compact | 464 | 36.5 | 40 | 662.6 | 1.89 / 2.17 | 35.89 / 58.80 |
| Webhook | Wasm compact | 464 | 36.5 | 47 | 676.9 | 1.72 / 2.04 | 35.52 / 68.69 |
| 1,024 events | JS JSON | 38,631 | 431.5 | 46 | 1771.8 | 3.42 / 3.72 | 61.84 / 336.77 |
| 1,024 events | Wasm JSON | 38,631 | 418.5 | 52 | 940.0 | 1.74 / 2.11 | 65.79 / 411.16 |
| 1,024 events | JS compact | 4,232 | 100 | 42 | 1224.2 | 1.89 / 2.17 | 36.51 / 112.33 |
| 1,024 events | Wasm compact | 4,232 | 99 | 42 | 684.3 | 1.73 / 2.04 | 36.07 / 75.33 |
| 16,384 events | JS JSON | 618,864 | 5702 | 72 | 9720.3 | 3.38 / 3.64 | 331.60 / 849.90 |
| 16,384 events | Wasm JSON | 618,864 | 5792.5 | 67 | 4342.8 | 1.75 / 2.15 | 325.84 / 650.77 |
| 16,384 events | JS compact | 67,652 | 1027.5 | 53 | 2653.5 | 1.90 / 2.18 | 95.13 / 271.84 |
| 16,384 events | Wasm compact | 67,652 | 993.5 | 45 | 1181.9 | 1.72 / 2.06 | 92.98 / 321.18 |

## Separating runtime and format effects

Each CPU ratio divides the first arm's weighted mean by the second arm's weighted mean. Values above one favor the second arm. The range covers four individual runs of the combined comparison. JavaScript and Wasm use identical JSON bytes in the first comparison and identical compact bytes in the second.

| Workload | JS / Wasm on JSON | JS / Wasm on compact | JS JSON / Wasm compact | Combined range |
| --- | ---: | ---: | ---: | ---: |
| Gateway | 1.06× | 1.12× | 1.15× | 0.95–1.45× |
| Webhook | 1.00× | 0.98× | 1.03× | 0.92–1.80× |
| 1,024 events | 1.88× | 1.79× | 2.59× | 2.01–3.48× |
| 16,384 events | 2.24× | 2.25× | 8.22× | 6.96–12.06× |

For each burst, subtract the control median time from the treatment median. Average those differences over four bursts with every producer in each position. Each cell shows the median gap in milliseconds across 12 rotations and the number of treatment wins. Negative gaps favor the treatment.

| Workload | Wasm JSON vs. JS JSON | JS compact vs. JS JSON | Wasm compact vs. JS compact | Wasm compact vs. JS JSON |
| --- | ---: | ---: | ---: | ---: |
| Gateway | -2.89 (6/12) | 5.71 (2/12) | -4.39 (8/12) | 0.94 (5/12) |
| Webhook | -0.46 (6/12) | 1.87 (5/12) | 0.46 (6/12) | 4.63 (5/12) |
| 1,024 events | -10.10 (8/12) | -49.83 (11/12) | -2.08 (7/12) | -62.74 (10/12) |
| 16,384 events | 2.73 (6/12) | -290.23 (12/12) | -1.61 (7/12) | -284.29 (12/12) |

## Linux replay

Cells show main-thread CPU in microseconds per request and peak process RSS in MiB. Values are medians from four fresh processes. Each process handled 48 warm-ups followed by 96 timed requests using prebuilt bodies. The driver ran on CPU 7 and workerd 2026-12-16 on CPU 4. At eight clients, the driver sends up to 4 KiB per connection before a 5 ms pause. Smaller requests may complete before that pause. These process high-water marks include workerd, V8, and startup. They are a separate measure from Cloudflare isolate memory.

| Workload | Clients | JS JSON | Wasm JSON | JS compact | Wasm compact |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gateway | 1 | 277.2 / 70.25 | 310.5 / 72.24 | 287.4 / 71.15 | 364.6 / 72.59 |
| Gateway | 8 | 272.2 / 70.94 | 277.1 / 72.27 | 322.6 / 71.07 | 286.0 / 72.78 |
| Webhook | 1 | 314.0 / 71.11 | 224.9 / 76.59 | 257.8 / 71.28 | 254.3 / 76.40 |
| Webhook | 8 | 253.6 / 71.21 | 261.7 / 77.24 | 237.2 / 71.47 | 204.5 / 76.43 |
| 1,024 events | 1 | 650.3 / 76.03 | 390.5 / 79.10 | 261.4 / 76.89 | 233.9 / 76.57 |
| 1,024 events | 8 | 691.5 / 77.52 | 476.7 / 80.42 | 374.3 / 77.41 | 345.5 / 76.67 |
| 16,384 events | 1 | 5455.9 / 80.64 | 3179.4 / 83.21 | 458.5 / 77.40 | 627.7 / 77.02 |
| 16,384 events | 8 | 5143.3 / 107.16 | 2767.2 / 97.78 | 571.4 / 83.84 | 665.7 / 82.13 |

All four runs on December 27, 2026 (US Central) used DFW. Every one of the 96 warm-ups and 1,152 timed requests matched the reference and joined to a successful invocation log. All timed requests reused sockets. No timed response carried the first-request flag. Of 858 Analytics observations, 769 were timed and none of those reported startup CPU.

## Method

All four deployments use the same Hono [routes and response code](../../examples/edge/routes.js). The [JS controls](control.js) use JSON.parse or a DataView decoder. The two Wasm Workers use the same 33,942-byte module with 64 KiB of linear memory and the same Rattle row operation for either format. The [producer](../staging/edge-lane.mjs) uses the generated encoder for both compact arms. The JSON controls use the same serializer. The study measures valid generated inputs. The JS controls do not enforce the Rattle scanner's full duplicate-key and numeric spelling policy.

- The gateway receives one JSON object or frame, matches a tenant path, validates the request, and returns an upstream shard and quota cost. The benchmark uses a fixed tenant and route. No upstream call takes place.
- The webhook receives 64 notifications and returns an ordered list of net amounts for paid USD events. Verification of sender identity and external delivery are outside this example.
- Analytics receives 1,024 or 16,384 cache events and aggregates requests, hits, total bytes, and saved bytes by region. Every 31st event uses a full-width value that needs a second compact word. The two sizes share a prefix. These counters do different work from the [cumulative latency study](../groups/large.md).

The four separate origins ran 4, 8, 8, and 4 simultaneous Node.js 24.18.0 producer threads. Each warmed one socket per origin before timing. Each randomized burst sent one or two requests per format and runtime combination. Every producer tried all four combinations in a rotation. Producers start from objects already in memory. Workload generation and waiting to fill a batch are excluded. Origin-specific network behavior can affect comparisons.

The client checks bytes, status, a case tag, and the complete expected response from the [fixtures](inputs.js). Each response is padded with JSON whitespace to 1,025–1,056 bytes to distinguish cases and warm-ups in Analytics. This adds overhead to small responses. Analytics observations must match the expected deployment, body size, status, and Wasm memory. The report weights CPU and memory statistics by sample interval. Counts are unweighted. Workers can retain state between different workloads, so a memory observation includes allocation history.

## Reproduce

Run `node bench/groups/format-report.js --edge` for the [local replay](../results/group-edge-local.json), [first](../results/group-edge-a4.json), [second](../results/group-edge-b8.json), [third](../results/group-edge-c8.json), and [fourth](../results/group-edge-d4.json) client runs and [Analytics observations](../results/group-edge-metrics.json). The [staging guide](../staging/README.md#compare-three-edge-operations) covers fresh measurements.
