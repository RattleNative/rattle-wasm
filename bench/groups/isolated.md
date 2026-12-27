# Independent JavaScript and Wasm Workers

**Wasm used less CPU and isolate memory for this JSON Lines workload.** On 1 MiB uploads with 16 cumulative groups, JavaScript used 3.05× as much sampled mean CPU after excluding startup. Across the workload mix, Wasm reduced median reported isolate memory by 47% and p95 by 33%. The tradeoffs were a larger bundle and a higher observed median startup CPU. At eight concurrent clients, lower Worker processing time did not yield lower client latency.

These results support using the Wasm reducer for recurring large reports when CPU or isolate memory is the constraint. They do not demonstrate a 10× speedup or predict performance for unrelated Hono applications.

## What ran

The [previous comparison](prefix.md) shared one isolate across all routes. This experiment used two gated Workers with different names and versions in the same account. Each used Hono, its own reusable upload buffer, the same four-window BYOB reader, 8 or 16 cumulative groups, and the same JSON response contract.

- **jsbins** used [JSON.parse and cumulative bins](js-report.js) with JavaScript totals and serialization. Its compressed bundle was 14.53 KiB with no Wasm payload.
- **wasmbins** used [automatic bins](../../examples/groups/README.md#automatic-cumulative-thresholds), ordered matching, typed totals, and the Wasm JSON encoder. Its compressed bundle was 26.31 KiB, including one 42,636-byte uncompressed module. Only the two automatic reductions, range metadata, encoder, memory, and input base were exported.

The [fixtures](fixtures.js) use unique keys, canonical integer tokens, and 64-byte records. Values cycle through 0–192 ms. Both implementations skip cached rows and non-2xx responses. The comparisons cover parsing, aggregation, copying, and rendering. They do not isolate the cost of Hono or establish equivalence for arbitrary JSON.

## Local process startup and memory

The [Linux driver](../group_isolated.py) launched 24 pairs of fresh workerd 2026-12-16 processes, alternating which version ran first. It used CPU 4 for workerd and CPU 7 for the loopback client. The first POST was 16 KiB with 16 groups. Each process then completed eight passes over the four fixtures. All 1,584 responses matched, including the first-request flag.

[Local samples](../results/group-isolated-local.json) measure wall time from process launch to readiness and to the first complete reply. RSS and the high-water mark cover the whole process, including workerd. Each column shows the median across processes. Cloudflare isolate startup CPU is a separate measurement.

| Worker | Processes | Ready ms | First reply ms | RSS after first reply (MiB) | Final RSS MiB | Peak RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| jsbins | 24 | 23.51 | 26.04 | 62.262 | 78.996 | 78.996 |
| wasmbins | 24 | 24.64 | 27.22 | 64.416 | 76.400 | 76.400 |

Wasm took about 1.2 ms longer to deliver the first response. It started with about 2.2 MiB more RSS after that reply, then ended with about 2.6 MiB less RSS after the mixed workload.

## Cloudflare comparison

The client sent 808 requests to two independent Workers through DFW on December 27, 2026. All responses and invocation outcomes passed. The runs with [four clients](../results/group-isolated-a4.json), [eight clients](../results/group-isolated-b8.json), [eight clients again](../results/group-isolated-c8.json), and [four clients again](../results/group-isolated-d4.json) used the same two deployments. Each run sent one initial 16 KiB request and four warm-ups per Worker before four timed rounds. The fixture order rotated through every position. For each fixture the first Worker alternated in JS, Wasm, Wasm, JS order. Requests in a burst ran concurrently against one Worker at a time.

The collector matched client requests to invocation logs before removing request identifiers. The [Analytics observations](../results/group-isolated-metrics.json) form a separate sample. A deployment version identifies each Worker, and each fixture has a unique response size without padding. Analytics timestamps assign observations to nonoverlapping runs. These samples include initial, warm-up, and timed calls and cannot be matched to individual clients.

### Startup, memory, and garbage collection

First calls count responses marked by each fresh module instance. Starts count sampled invocations with positive `startupCpuTimeUs`. The two measurements have different denominators. Startup CPU percentiles include only these positive observations. The remaining columns use all samples. GC observations count rows with positive `gcTimeUs`, and full collections sum the observed `fullGcCount`. Counts are unweighted. Means and p50 / p95 use sample interval weights. Wasm linear memory is reported separately and is never added to the isolate measurement.

| Worker | Requests | First calls | Samples | Starts | Startup CPU µs | Wasm bytes | Isolate MiB | GC observations | Full collections | Mean GC µs | GC µs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| jsbins | 404 | 13 | 358 | 11 | 5845 / 11433 | 0 / 0 | 3.377 / 3.755 | 174 | 0 | 183.4 | 0 / 605 |
| wasmbins | 404 | 12 | 312 | 12 | 6472 / 9130 | 65536 / 65536 | 1.790 / 2.501 | 0 | 0 | 0.0 | 0 / 0 |

Only 11 JS and 12 Wasm startup samples were observed. The median startup CPU was about 11% higher for Wasm, while p95 was lower. These small samples give limited evidence about cold starts. No sample recorded a full GC. JS reported positive GC time in 174 of 358 samples. Wasm recorded none in 312 samples. Zero recorded GC time cannot establish that the adapter allocates nothing.

### CPU by workload

Exclude observations with positive startup CPU. The sample column lists JS / Wasm counts. Means and p50 / p95 are weighted microseconds per invocation. The ratio divides the JS mean by the Wasm mean. Wins count runs in which the Wasm mean was lower. Time samples from the two Workers are independent.

| Workload | Samples | JS mean | Wasm mean | JS / Wasm | Wins | JS p50 / p95 | Wasm p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 16-groups-16KiB | 83 / 77 | 540.3 | 419.6 | 1.29× | 4/4 | 523 / 810 | 431 / 648 |
| 8-groups-256KiB | 85 / 74 | 2440.6 | 1238.9 | 1.97× | 4/4 | 2142 / 4871 | 989 / 2727 |
| 16-groups-256KiB | 83 / 67 | 2569.0 | 982.1 | 2.62× | 4/4 | 1874 / 8055 | 894 / 1574 |
| 16-groups-1MiB | 96 / 82 | 8688.9 | 2846.1 | 3.05× | 4/4 | 6967 / 18367 | 2654 / 4700 |

The ratio was smallest on 16 KiB uploads. At 1 MiB the JS mean exceeded the Wasm mean by about 5,843 µs. The JS mean GC time on that workload was 538 µs. GC alone cannot explain the CPU difference. The samples also do not establish that increasing the number of groups improves performance.

### Memory and GC by workload

These rows also exclude samples with positive startup CPU. Isolate memory reflects shared runtime state and previous calls within that deployment. It does not measure bytes allocated by a single request.

| Workload | Worker | Samples | Isolate p50 / p95 MiB | GC observations | Full collections | Mean GC µs |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 16-groups-16KiB | jsbins | 83 | 3.393 / 3.898 | 3 | 0 | 6.0 |
| 16-groups-16KiB | wasmbins | 77 | 1.808 / 2.481 | 0 | 0 | 0.0 |
| 8-groups-256KiB | jsbins | 85 | 3.376 / 3.755 | 34 | 0 | 101.7 |
| 8-groups-256KiB | wasmbins | 74 | 1.791 / 2.507 | 0 | 0 | 0.0 |
| 16-groups-256KiB | jsbins | 83 | 3.376 / 3.752 | 41 | 0 | 98.5 |
| 16-groups-256KiB | wasmbins | 67 | 1.790 / 2.504 | 0 | 0 | 0.0 |
| 16-groups-1MiB | jsbins | 96 | 3.376 / 3.881 | 96 | 0 | 538.3 |
| 16-groups-1MiB | wasmbins | 82 | 1.780 / 2.463 | 0 | 0 | 0.0 |

Wasm recorded lower median and p95 memory in all four runs, including startup observations. All JS samples reported zero Wasm memory. All Wasm samples reported one 64 KiB page.

| Run | Clients | JS p50 / p95 MiB | Wasm p50 / p95 MiB |
| ---: | ---: | ---: | ---: |
| 1 | 4 | 3.376 / 3.393 | 1.765 / 2.374 |
| 2 | 8 | 3.378 / 4.008 | 1.809 / 2.504 |
| 3 | 8 | 3.376 / 3.626 | 1.751 / 2.562 |
| 4 | 4 | 3.379 / 3.645 | 2.086 / 2.286 |

### Client and Worker latency

The table shows p50 / p95 in milliseconds for timed calls only, using nearest ranks over 32 requests per case and Worker at four clients and 64 at eight. Client timing spans Fetch through response consumption. Worker wall time comes from the corresponding invocation log and has whole-millisecond precision.

| Clients | Workload | JS client | JS Worker | Wasm client | Wasm Worker |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | 16-groups-16KiB | 43.7 / 338.1 | 0 / 2 | 38.0 / 410.6 | 0 / 3 |
| 4 | 8-groups-256KiB | 208.6 / 336.3 | 4 / 5 | 139.4 / 354.8 | 3 / 4 |
| 4 | 16-groups-256KiB | 218.7 / 325.0 | 3 / 12 | 129.5 / 342.6 | 2 / 4 |
| 4 | 16-groups-1MiB | 585.0 / 861.5 | 12 / 21 | 368.4 / 885.6 | 7 / 14 |
| 8 | 16-groups-16KiB | 80.8 / 376.1 | 0 / 3 | 94.1 / 405.5 | 0 / 3 |
| 8 | 8-groups-256KiB | 189.1 / 386.3 | 4 / 8 | 220.4 / 385.8 | 3 / 5 |
| 8 | 16-groups-256KiB | 184.3 / 479.0 | 4 / 10 | 250.0 / 442.7 | 3 / 4 |
| 8 | 16-groups-1MiB | 441.8 / 900.4 | 15 / 38 | 700.4 / 984.2 | 8 / 15 |

At eight clients with 1 MiB uploads, the Wasm Worker had a lower median wall time (8 vs. 15 ms) but a higher client median (700.4 vs. 441.8 ms). The client ranking reversed at four clients. The Worker timings cannot explain the full gap. This test did not separately time connection setup, upload, network scheduling, or response transfer. The two origins may experience different transport conditions.

## Reproduce

Follow the [separate Worker procedure](../staging/README.md#compare-independent-cumulative-workers) to build the deployment artifacts, run the local checks, and collect a new trial. The local process driver writes `build/group-isolated-local.json`. Reproduce the recorded tables offline from the repository root.

```sh
node bench/groups/isolated-report.js
node bench/staging/report.js --group-isolated bench/results/group-isolated-{a4,b8,c8,d4,metrics}.json
```
