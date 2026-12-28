# Independent Workers for large SDK batches

At 32,768 records, Hono JS used **11.93× the sampled mean Worker CPU** of the generated compact path. The four run ratios were 13.38×, 9.64×, 12.98×, and 13.72×. The pooled result clears 10×, with three of four runs above that mark. The ratio of median client times was **7.10×**. These numbers apply to this grouped report, producer, and connection.

For producers that already send JSONL, the identical-byte comparison is more relevant. Hono JS used **5.19×** the mean Worker CPU of Wasm JSONL at 32,768 rows. Switching from Wasm JSONL to compact lowered Worker CPU by another factor of 2.30 and cut request bytes by 91.3%. The difference includes framing, parsing, and upload behavior. It cannot be attributed to the Wasm execution engine alone.

## Cloudflare Workers

The table shows bytes per request, median producer thread CPU, the number of timed Analytics observations, weighted mean Worker CPU, isolate memory p50 and p95 in MiB, and end-to-end client times in milliseconds. Each client distribution contains 72 timed requests.

| Rows | Path | Bytes | Producer µs | Samples | Worker µs | Memory p50 / p95 | Time p50 / p95 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 4,096 | Hono JS | 194,871 | 1455.5 | 70 | 2437.0 | 3.40 / 4.63 | 150.07 / 237.89 |
| 4,096 | Wasm JSONL | 194,871 | 1519 | 65 | 891.4 | 1.74 / 2.07 | 128.37 / 244.75 |
| 4,096 | Wasm gzip | 21,295 | 2084.5 | 69 | 1511.9 | 5.53 / 9.47 | 86.59 / 169.97 |
| 4,096 | Wasm compact | 16,920 | 132.5 | 56 | 694.5 | 1.79 / 1.98 | 38.19 / 99.14 |
| 8,192 | Hono JS | 389,672 | 2787 | 72 | 4331.8 | 3.39 / 5.65 | 254.65 / 395.55 |
| 8,192 | Wasm JSONL | 389,672 | 2872 | 61 | 1221.9 | 1.74 / 2.05 | 187.62 / 405.91 |
| 8,192 | Wasm gzip | 42,571 | 3956.5 | 68 | 2057.0 | 6.52 / 10.25 | 110.59 / 287.24 |
| 8,192 | Wasm compact | 33,852 | 231 | 56 | 753.3 | 1.81 / 2.30 | 51.23 / 138.91 |
| 16,384 | Hono JS | 779,433 | 5941 | 71 | 7558.2 | 3.39 / 5.39 | 442.10 / 663.48 |
| 16,384 | Wasm JSONL | 779,433 | 5770 | 65 | 1826.9 | 1.74 / 2.04 | 357.80 / 637.01 |
| 16,384 | Wasm gzip | 84,788 | 8101.5 | 71 | 4038.1 | 6.34 / 10.16 | 157.53 / 367.47 |
| 16,384 | Wasm compact | 67,676 | 404.5 | 56 | 816.2 | 1.79 / 2.00 | 75.21 / 229.25 |
| 32,768 | Hono JS | 1,558,911 | 11995 | 71 | 14697.8 | 3.40 / 4.38 | 797.69 / 1230.46 |
| 32,768 | Wasm JSONL | 1,558,911 | 12616 | 71 | 2832.8 | 1.75 / 2.20 | 582.65 / 1205.40 |
| 32,768 | Wasm gzip | 169,660 | 16460 | 70 | 6663.4 | 5.28 / 11.62 | 220.24 / 488.90 |
| 32,768 | Wasm compact | 135,348 | 667 | 69 | 1231.5 | 1.78 / 2.13 | 112.35 / 312.51 |

## CPU and elapsed time

The first two ratios divide Hono JS mean Worker CPU by the Wasm mean for the same row count. The range shows the four individual JS-to-compact ratios. For paired timing, take the median for each format within a burst, subtract the control from compact, and average the four differences in each rotation. The table shows the median across 12 rotations and the number of compact wins. Negative values favor compact.

| Rows | JS / Wasm JSONL | JS / compact | JS / compact by run | vs. JS ms | vs. Wasm JSONL ms | vs. gzip ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4,096 | 2.73× | 3.51× | 2.63–5.18× | -108.85 (12/12) | -87.68 (12/12) | -54.42 (12/12) |
| 8,192 | 3.55× | 5.75× | 4.50–7.04× | -200.64 (12/12) | -163.16 (12/12) | -65.11 (12/12) |
| 16,384 | 4.14× | 9.26× | 7.72–10.28× | -328.55 (12/12) | -308.61 (12/12) | -90.68 (11/12) |
| 32,768 | 5.19× | 11.93× | 9.64–13.72× | -613.10 (12/12) | -545.19 (12/12) | -100.46 (11/12) |

All four runs used the DFW location. All 96 warm-ups and 1,152 timed responses matched the reference and joined to successful invocation logs. All timed requests reused a socket and none carried the first-request flag. Of 1,157 Analytics observations, 1,061 covered timed requests. None of those reported startup CPU.

The [small-batch study](sizes.md) measured a 6.06× JS-to-compact CPU ratio at 4,096 rows on one shared Worker. Here the same row count yielded 3.51×. The control's mean CPU fell from 3,802 to 2,437 µs while compact went from 628 to 694 µs. Worker placement, competing requests, and the mix of batch sizes differ between trials. The [earlier dedicated codec](formats.md) also used a shared Worker. These comparisons cannot isolate the cost of code generation.

## Choosing a format

- **Use Wasm JSONL for existing JSONL producers.** Median isolate memory was 1.74–1.75 MiB, slightly lower than compact across all four sizes. No timed sample reported garbage collection for either path.
- **Use compact for controlled producers with typed rows.** At 32,768 rows, median isolate memory fell from 3.40 to 1.78 MiB relative to Hono JS, about 48%. The p95 fell from 4.38 to 2.13 MiB. Median producer CPU fell from 11,995 to 667 µs. Producers starting with serialized JSONL would have to pay a conversion cost outside this experiment.
- **Use gzip when preserving JSONL and reducing upload time justify the extra memory.** It cut the largest JSONL body from 1,558,911 to 169,660 bytes but had the highest producer CPU and isolate memory p95 at every size. At 32,768 rows, its p95 reached 11.62 MiB.
- **Choose batch size based on the latency budget.** Compact at 16,384 rows took 75.21 ms at p50 and 229.25 ms at p95. Doubling the rows raised those times to 112.35 and 312.51 ms while reducing average Worker CPU per row from about 50 to 38 ns. These times exclude any delay while accumulating a batch.

## What the measurements cover

On December 27, 2026 (US Central), four gated Cloudflare Workers ran the same 16 cumulative latency groups. The [staging wrapper](sizes.js) assigned each format a separate deployment. Hono JS used the cumulative JavaScript implementation without a Wasm module. Wasm JSONL, gzip, and compact loaded identical 51,712-byte modules containing both SDK example schemas. Only `/latency` was exercised. The SDK dispatches by media type and shares the Rattle histogram and result encoder across formats.

The [fixtures](size-inputs.js) extend the same seeded sequence from the [small-batch study](sizes.md) to 32,768 rows in declared field order. Each smaller batch is a prefix. A producer starts from in-memory objects and either serializes JSONL, compresses that JSONL at gzip level 1, or uses the allocating [generated TypeScript encoder](../../examples/groups/README.md#serve-three-input-formats). The largest JSONL request needs 1,558,911 bytes. The staging gate and the gzip expansion budget were set to 2 MiB for these trials. Both defaults remain 1 MiB.

Four runs used 4, 8, 8, and 4 simultaneous producer threads on Node.js 24.18.0. Each burst sent one or two requests to each Worker. Every producer warmed one connection per origin. Each timed rotation randomized four bursts so each producer sent one request to each format at the same size. The [client](../staging/producer-lane.js) checked the expected byte length, response status, case tag, and complete padded JSON. The timer includes fresh encoding and ends after reading the response. Separate origins have independent connections, so transport effects can differ across Workers.

Cloudflare Analytics samples are grouped by deployment and response length, with distinct padding for warm-ups. CPU means and memory percentiles use the sample interval as weight. Sample counts are unweighted. Memory measures the isolate at sampled invocations. The same Worker processes multiple sizes, so allocation history can affect later observations. Each Wasm instance uses 64 KiB of linear memory in addition to host runtime and request state. Analytics has no request ID for linking CPU or memory to individual client times.

## Local peak memory under overlap

The [Linux replay](../group_formats.py) uses the prebuilt Workers with pre-encoded bodies. Each cell gives median main-thread CPU in microseconds per request and median peak process RSS in MiB over four fresh processes. Each process handled 48 warm-ups and 96 timed requests. The eight-client case holds every upload at 4 KiB for 5 ms before sending the remainder. Worker order rotates across trials. The driver ran on logical CPU 7 and workerd 2026-12-16 on CPU 4.

| Rows | Clients | Hono JS | Wasm JSONL | Wasm gzip | Wasm compact |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4096 | 1 | 703.7 / 77.77 | 203.9 / 77.56 | 439.4 / 85.74 | 88.7 / 77.94 |
| 4096 | 8 | 710.2 / 97.41 | 247.7 / 87.68 | 451.3 / 89.10 | 117.5 / 78.28 |
| 8192 | 1 | 1337.0 / 81.52 | 353.5 / 81.54 | 863.1 / 90.63 | 115.2 / 78.90 |
| 8192 | 8 | 1363.9 / 103.24 | 376.9 / 90.51 | 779.0 / 94.76 | 136.7 / 80.17 |
| 16384 | 1 | 2610.7 / 83.29 | 608.5 / 82.45 | 1546.8 / 95.81 | 150.4 / 76.40 |
| 16384 | 8 | 2761.1 / 108.03 | 656.5 / 95.52 | 1500.2 / 100.52 | 208.2 / 82.94 |
| 32768 | 1 | 4927.7 / 85.91 | 1132.1 / 83.65 | 2830.0 / 101.98 | 254.8 / 77.54 |
| 32768 | 8 | 5050.5 / 115.06 | 1214.1 / 99.16 | 2899.2 / 118.55 | 297.5 / 87.81 |

At 32,768 rows and eight overlapping requests, compact reduced peak RSS by 23.7% against Hono JS. Wasm JSONL reduced it by 13.8%. Gzip used 3.0% more. At 4,096 rows and one request at a time, compact and Hono JS were within 0.2 MiB. These high-water marks include workerd and V8, startup, warm-up, and buffers. They cannot be compared directly with Cloudflare isolate memory. Main-thread CPU excludes producer work and work on other threads.

## Reproduce

Run `node bench/groups/format-report.js --large` to verify the [local results](../results/group-large-local.json), [first](../results/group-large-a4.json), [second](../results/group-large-b8.json), [third](../results/group-large-c8.json), and [fourth](../results/group-large-d4.json) client runs and [Analytics observations](../results/group-large-metrics.json). Use the [staging guide](../staging/README.md#isolate-the-generated-sdk-formats) to collect a new series.
