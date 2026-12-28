# Edge analytics on identical JSON

This experiment used the original SIMD prefix check at revision `b8fba1b`. See the [same-origin follow-up](shared.md) for all six field orders and a comparison of streaming window sizes.

At 16,384 records, Hono JS used **3.87× the mean Worker CPU of the fused path**. All four implementations received the same 618,864 JSONL bytes. The target of 5× would require at most 1,572 µs per request at the observed JS mean. The fused Worker measured 2,032 µs, leaving about 460 µs to save. None of the four runs reached 5×.

- **Start with the [vector Worker](../../examples/edge/README.md#try-the-simd-and-fused-worker) for analytics in declared order.** It reduced sampled mean CPU by 44.5% from the original Wasm implementation. Its client p50 was the lowest of the four at 355.39 ms. For reversed keys, the local parser replay favored the original.
- **Consider fused output when Worker CPU is the priority.** It reduced the original Wasm CPU by 47.8%. The additional reduction from Vector was 5.8% overall, and Fused used less CPU in three of four runs. Isolate memory p50 was 1.79 MiB for Fused, 1.75 MiB for Original, and 2.88 MiB for JS. A smaller request-local allocation did not establish a lower isolate footprint than Original.
- **Keep the small-request path optional.** Gateway and webhook CPU ratios varied across runs. The fused gateway used about 13% more CPU than Hono JS. Webhook CPU fell by about 8%, but its paired client time was lower in only four of twelve rotations.

The large-batch CPU gain did not carry over to client latency. Fused took 485.52 ms at p50 versus 483.61 ms for JS, winning five of twelve paired rotations. Median local transport write time varied from 275.74 ms on Vector to 384.62 ms on Fused. Each Worker had its own connections. Those write times describe the client transport and do not establish when the edge received the last byte. A follow-up measuring handler latency should interleave the arms on the same origin.

## Cloudflare Workers

Each client distribution contains 72 timed requests. Bytes exclude headers. Producer CPU is the median thread CPU for fresh encoding in microseconds. Worker CPU is the weighted mean in microseconds from Analytics. Memory is the sampled isolate reading in MiB. Client time in milliseconds includes encoding, upload, and the complete response.

| Workload | Arm | Bytes | Producer µs | Samples | Worker µs | Memory p50 / p95 | Time p50 / p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Gateway | Hono JS | 40 | 30.5 | 52 | 591.2 | 3.13 / 3.49 | 34.69 / 59.19 |
| Gateway | Original | 40 | 32 | 55 | 638.8 | 1.75 / 2.17 | 32.36 / 53.93 |
| Gateway | Vector | 40 | 31 | 46 | 606.9 | 1.76 / 2.17 | 31.37 / 64.13 |
| Gateway | Fused | 40 | 30 | 48 | 665.9 | 1.77 / 1.89 | 33.42 / 60.79 |
| Webhook | Hono JS | 2,758 | 60.5 | 53 | 700.5 | 3.14 / 3.48 | 37.44 / 68.66 |
| Webhook | Original | 2,758 | 59.5 | 57 | 654.3 | 1.75 / 2.16 | 35.46 / 77.00 |
| Webhook | Vector | 2,758 | 59 | 48 | 671.9 | 1.84 / 2.26 | 34.12 / 66.70 |
| Webhook | Fused | 2,758 | 58.5 | 48 | 642.2 | 1.76 / 2.30 | 41.56 / 76.54 |
| 1,024 events | Hono JS | 38,631 | 353.5 | 51 | 1416.9 | 3.42 / 3.46 | 92.88 / 484.48 |
| 1,024 events | Original | 38,631 | 378.5 | 57 | 841.9 | 1.68 / 2.14 | 83.35 / 511.65 |
| 1,024 events | Vector | 38,631 | 370.5 | 50 | 772.6 | 1.80 / 2.25 | 76.07 / 370.49 |
| 1,024 events | Fused | 38,631 | 359 | 55 | 696.3 | 1.75 / 1.95 | 96.47 / 436.00 |
| 16,384 events | Hono JS | 618,864 | 5940 | 71 | 7861.4 | 2.88 / 3.39 | 483.61 / 953.09 |
| 16,384 events | Original | 618,864 | 5959.5 | 71 | 3890.6 | 1.75 / 2.15 | 383.10 / 944.84 |
| 16,384 events | Vector | 618,864 | 6008 | 71 | 2158.7 | 1.81 / 2.52 | 355.39 / 862.91 |
| 16,384 events | Fused | 618,864 | 5910 | 72 | 2032.5 | 1.79 / 2.21 | 485.52 / 918.18 |

## CPU ratios and paired latency

Each CPU ratio divides the first arm's weighted mean by the second arm's weighted mean. Values above one favor the second arm. The range shows the four individual runs for JS versus fused.

| Workload | JS / Original | JS / Vector | JS / Fused | Vector / Fused | JS / Fused range |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gateway | 0.93× | 0.97× | 0.89× | 0.91× | 0.79–1.08× |
| Webhook | 1.07× | 1.04× | 1.09× | 1.05× | 0.67–1.41× |
| 1,024 events | 1.68× | 1.83× | 2.03× | 1.11× | 1.30–2.35× |
| 16,384 events | 2.02× | 3.64× | 3.87× | 1.06× | 2.88–4.33× |

For each burst, subtract the control median time from the treatment median. Average those differences over four bursts with every producer in each position. Each cell shows the median gap in milliseconds across 12 rotations and the number of treatment wins. Negative gaps favor the treatment.

| Workload | Original vs. JS | Vector vs. JS | Fused vs. Vector | Fused vs. JS |
| --- | ---: | ---: | ---: | ---: |
| Gateway | -2.32 (9/12) | -6.14 (8/12) | 4.73 (4/12) | 2.78 (3/12) |
| Webhook | -2.14 (7/12) | -6.43 (9/12) | 10.18 (4/12) | 6.07 (4/12) |
| 1,024 events | 0.14 (6/12) | -31.98 (11/12) | 33.90 (4/12) | -22.48 (8/12) |
| 16,384 events | -66.99 (8/12) | -141.84 (9/12) | 58.08 (3/12) | 41.08 (5/12) |

## Linux replay

Cells show main-thread CPU in microseconds per request and peak process RSS in MiB. Values are medians from four fresh processes. Each process handled 48 warm-ups followed by 96 timed requests using prebuilt bodies. The driver ran on CPU 7 and workerd 2026-12-16 on CPU 4. At eight clients, the driver sends up to 4 KiB per connection before a 5 ms pause. Smaller requests may complete before that pause. These process high-water marks include workerd, V8, and startup. They are a separate measure from Cloudflare isolate memory.

| Workload | Clients | Hono JS | Original | Vector | Fused |
| --- | ---: | ---: | ---: | ---: | ---: |
| Gateway | 1 | 280.3 / 70.59 | 237.3 / 72.50 | 243.4 / 72.34 | 218.0 / 72.17 |
| Gateway | 8 | 267.2 / 70.57 | 190.8 / 72.51 | 264.3 / 72.87 | 249.0 / 72.60 |
| Webhook | 1 | 185.9 / 71.19 | 148.4 / 76.62 | 105.9 / 77.36 | 174.1 / 77.29 |
| Webhook | 8 | 290.6 / 71.26 | 257.8 / 76.75 | 254.8 / 77.77 | 266.0 / 77.17 |
| 1,024 events | 1 | 821.8 / 76.16 | 447.5 / 79.60 | 491.2 / 79.57 | 399.4 / 79.90 |
| 1,024 events | 8 | 714.1 / 77.68 | 479.9 / 80.34 | 376.1 / 79.84 | 365.6 / 81.41 |
| 16,384 events | 1 | 5382.8 / 81.49 | 3036.7 / 81.04 | 1435.5 / 82.97 | 1496.2 / 81.44 |
| 16,384 events | 8 | 3941.1 / 106.43 | 2701.2 / 97.07 | 1390.3 / 96.37 | 1272.1 / 96.63 |

The four runs on December 27, 2026 (US Central) reached DFW, with 4, 8, 8, and 4 simultaneous Node.js 24.18.0 producers. Each burst sent one or two requests to every Worker, rotating each producer through all four arms. All 96 warm-ups and 1,152 timed responses matched the reference and joined to successful invocation logs. Every timed request reused a socket. No timed response carried the first-request flag. Of 997 Analytics observations, 905 were timed, with no sampled startup CPU.

## What changed

All paths share the [Hono routes](../../examples/edge/routes.js), generated JSON fixtures, and response contract from the [edge comparison](README.md). The gateway receives one JSON object and the webhook receives 64 JSON Lines. Analytics receives either 1,024 or 16,384 JSON Lines in declaration order. The largest input is 618,864 bytes and includes a ten-digit unsigned value every 31 rows. The same producer serializes each request from in-memory objects. No compact frames or compression are used in this trial.

- **Hono JS** uses the JavaScript controls without Wasm.
- **Original** uses the 33,942-byte module with the original row decoder, JS merging and JSON output.
- **Vector** uses the [SIMD analytics decoder](../../examples/edge/fast/analytics.rt) with the existing JS merge and response path. Other routes use the original row decoders.
- **Fused** loads the same 52,467-byte module as Vector. The [adapter](../../examples/edge/fast/binding.js) passes each bounded window to one synchronous [Rattle function](../../examples/edge/fast/execute.rt). It consumes any tail, merges counts, and writes JSON on the final call. Requests shorter than one window avoid a separate counter array. Full windows preserve request-local counters across reads. The final response still requires an owned copy. The comparison with Vector includes changes to the reader and accumulator as well as JSON serialization.

All Wasm paths start with one 64 KiB linear memory. The temporary gated deployments pad successful responses to identify the case in Analytics. Different origins use independent connections. CPU means and memory percentiles use sample-interval weights. Isolate memory can reflect prior requests on the same Worker. The benchmark excludes downstream I/O, request authentication outside the staging gate, and time spent accumulating batches.

## Parser replay

The [Node.js replay](kernel.js) uses the same 20 input windows on each pass and compares all result words. It rotates the copy, original, and vector paths across nine measured rounds after three warm-up rounds. Each round replays 40 complete inputs per decoder and 4,000 for the short copy control. The [saved data](../results/group-edge-fast-kernel.json) uses Node.js 26.13.1 thread CPU on logical CPU 5.

| Field order | Copy only µs | Original with copy µs | Vector with copy µs |
| --- | ---: | ---: | ---: |
| Declared | 6.00 | 1,634.00 | 486.57 |
| Reversed | 6.42 | 5,236.73 | 5,680.48 |

The SIMD path used about 70% less thread CPU for declared order and about 8% more for reversed keys. A prefix mismatch sends the rest of the current window through the checked parser. Only the declared order was tested on Cloudflare. This replay isolates the reducer and copy and omits HTTP, scheduling of reads, and JSON output.

## Reproduce

Run `node bench/groups/format-report.js --edge-fast` to check the [local replay](../results/group-edge-fast-local.json), [first](../results/group-edge-fast-a4.json), [second](../results/group-edge-fast-b8.json), [third](../results/group-edge-fast-c8.json), and [fourth](../results/group-edge-fast-d4.json) runs and [Analytics observations](../results/group-edge-fast-metrics.json). See the [staging instructions](../staging/README.md#compare-the-edge-implementations-on-identical-json) for fresh measurements.
