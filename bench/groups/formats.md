# Encoding and uploading grouped reports on one origin

Hono JS reading JSONL used **11.28–13.14×** the sampled mean Worker CPU of compact Wasm across the four pooled populations. On identical JSONL bytes the JS-to-Wasm CPU ratio was **4.13–5.29×**. Compact had the lowest median end-to-end time in all four cases.

See the [generated SDK study](sizes.md) for smaller batches between 1 and 4,096 rows.

## Comparison

The [previous study](shared.md) found that writing prebuilt JSONL to the client transport accounted for most of the elapsed time. Here the timer starts with 16,384 in-memory objects and ends after reading the entire response. Each request computes the same 16 cumulative latency groups. The experiment changes both the producer and the Worker when the wire format changes.

| Arm | Producer | Receiver |
| --- | --- | --- |
| Hono JS | Serialize JSONL | Decode text, JSON.parse, cumulative bins |
| Wasm JSONL | Serialize identical JSONL | Generated SIMD with ordered fallback |
| gzip | Serialize JSONL and gzip at level 1 | Stream through DecompressionStream into the same SIMD reducer |
| Compact | Write little-endian headers with optional duration extensions | Checked lookahead decoder and histogram |

The [producer](format-inputs.js) uses the same [encoders and seeded rows](wire-inputs.js) as the earlier wire trials. The normal distribution samples a full-width unsigned duration about once in 32 rows. Long does so about half the time. Each distribution is repeated with the three keys rotating through all six orders. Both JSONL controls receive the same bytes. Compact preserves the field values and ignores key order.

The [Worker](formats.js) shares one 48,566-byte Wasm module, one 64 KiB linear memory, and one reusable upload buffer per isolate. Each arm uses Hono. Compressed bodies use `application/gzip` with no HTTP content coding. The [stream reader](wire.js) caps expanded content at 1 MiB and forwards complete lines as it reads. The [compact format](compact.md#record-layout) requires a Boolean, a 16-bit unsigned status, and a 32-bit unsigned duration. Its producer reserves eight bytes per row even when it sends fewer.

## Upload size

| Distribution and layout | JSONL bytes | gzip bytes | Compact bytes |
| --- | ---: | ---: | ---: |
| Normal, declared | 779,433 | 84,788 | 67,676 |
| Normal, rotating | 779,433 | 125,142 | 67,676 |
| Long, declared | 834,987 | 121,235 | 98,060 |
| Long, rotating | 834,987 | 162,457 | 98,060 |

Key rotation increased gzip size by 47.6% on normal and 34.0% on long, with no change in the JSONL or compact sizes. All compressed and compact bodies are smaller than their raw equivalents. The compression ratios depend on this narrow schema and the repeated names.

## Local Worker memory

The [Linux driver](../group_formats.py) starts a fresh workerd 2026-12-16 process for each format, input, concurrency, and round. It runs the exact staged Worker with one treatment active. The client uses prebuilt bodies and checks each response. With eight clients it pauses all uploads after the first 4,096 bytes for 5 ms to force overlap. The driver ran on CPU 7 and workerd on CPU 4.

Each cell shows median main-thread CPU in µs per request and median peak process RSS in MiB over [four balanced rounds](../results/group-formats-local.json). Each of 128 processes served 48 warm-ups and 96 timed requests, for 18,432 verified responses. RSS includes startup and the whole runtime. The main-thread counter excludes other threads.

| Population | Clients | Hono JS | Wasm JSONL | gzip | Compact |
| --- | ---: | ---: | ---: | ---: | ---: |
| normal | 1 | 2757.9 / 84.25 | 633.6 / 82.64 | 1647.5 / 96.16 | 174.3 / 76.83 |
| normal | 8 | 2730.4 / 109.28 | 691.0 / 95.42 | 1647.1 / 102.06 | 187.9 / 82.89 |
| normal-rotating | 1 | 3140.6 / 84.32 | 822.6 / 83.47 | 1978.6 / 95.18 | 164.3 / 76.41 |
| normal-rotating | 8 | 3250.4 / 112.37 | 876.0 / 95.98 | 2121.9 / 100.32 | 199.2 / 82.81 |
| long | 1 | 2985.1 / 84.42 | 692.5 / 82.58 | 2126.4 / 95.49 | 194.6 / 77.24 |
| long | 8 | 2992.2 / 111.86 | 797.4 / 97.59 | 2097.6 / 108.79 | 246.2 / 86.08 |
| long-rotating | 1 | 3226.4 / 84.85 | 898.1 / 83.09 | 2410.6 / 95.71 | 178.4 / 76.78 |
| long-rotating | 8 | 3262.6 / 111.46 | 886.4 / 98.40 | 2388.0 / 109.15 | 202.7 / 86.50 |

Compact had the lowest median process peak RSS in every local comparison. gzip had a lower peak than JS for some concurrent uploads, but exceeded the raw Wasm JSONL path in all eight cases. Streaming decompression still requires runtime state and intermediate buffers.

## Cloudflare Workers

The [client](../staging/formats.js) ran through DFW on December 27, 2026. The four runs used [four](../results/group-formats-a4.json), [eight](../results/group-formats-b8.json), [eight](../results/group-formats-c8.json), and [four](../results/group-formats-d4.json) concurrent requests per burst. Each [lane](../staging/format-lane.mjs) used a dedicated Node.js 24.18.0 thread and a single persistent HTTP/1.1 socket pool. Threads prepared the objects and reference answers before warm-up. They encoded a fresh upload on each request. CPU measures just the producer thread during encoding. Elapsed time includes encoding, writing the request, waiting for headers, and reading the reply. It excludes object generation, thread initialization, and response validation.

All 1,248 requests returned exact reports with successful invocation outcomes. All 1,152 timed requests reused connections. Each response contains diagnostic JSON whitespace for a unique size from 1,025 to 1,056 bytes across 32 timed and warm-up cases. All [1,059 Analytics observations](../results/group-formats-metrics.json) fit a single run. We excluded 85 warm-ups. None of the 974 timed observations reported startup CPU. Analytics sample counts are unweighted. Worker CPU and memory use sampling interval weights.

The shared isolate reported 4.93 MiB at p50 and 9.16 MiB at p95 across timed samples. Its linear memory remained at 64 KiB. A sample can include retained state from previous treatments, so these figures describe the whole deployment. The fresh-process comparison above separates the active workloads locally.

### Producer and Worker costs

Each row has 72 timed client requests. Producer CPU and wall time are medians. Worker CPU is the sampled mean. Client p50 and p95 cover the complete producer-to-response interval.

| Population | Arm | Producer CPU (µs) | Encoding (ms) | Worker samples | Worker CPU (µs) | Client p50 / p95 (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| normal | Hono JS | 5680.5 | 5.75 | 66 | 8100.3 | 347.94 / 748.77 |
| normal | Wasm JSONL | 5652 | 5.69 | 61 | 1580.8 | 337.87 / 668.94 |
| normal | gzip | 7692 | 7.73 | 58 | 3918.6 | 109.23 / 184.68 |
| normal | Compact | 686 | 0.71 | 61 | 718.1 | 59.38 / 292.12 |
| normal-rotating | Hono JS | 6309.5 | 6.39 | 68 | 8585.2 | 359.90 / 772.29 |
| normal-rotating | Wasm JSONL | 6356 | 6.42 | 59 | 2076.8 | 344.95 / 660.49 |
| normal-rotating | gzip | 9587.5 | 9.62 | 55 | 4128.0 | 117.94 / 193.74 |
| normal-rotating | Compact | 747 | 0.77 | 56 | 675.6 | 60.88 / 150.22 |
| long | Hono JS | 6098.5 | 6.17 | 64 | 8907.6 | 376.05 / 677.78 |
| long | Wasm JSONL | 6328.5 | 6.36 | 60 | 1683.9 | 346.49 / 922.28 |
| long | gzip | 9176.5 | 9.29 | 65 | 3967.7 | 110.52 / 207.69 |
| long | Compact | 1076 | 1.10 | 62 | 784.4 | 78.44 / 135.83 |
| long-rotating | Hono JS | 6825 | 6.88 | 64 | 8939.0 | 361.85 / 700.78 |
| long-rotating | Wasm JSONL | 6827 | 6.88 | 62 | 2072.6 | 393.23 / 695.19 |
| long-rotating | gzip | 11027 | 11.06 | 58 | 4484.4 | 130.24 / 235.36 |
| long-rotating | Compact | 1163.5 | 1.21 | 55 | 680.2 | 78.86 / 122.53 |

Compact had the lowest median producer CPU, sampled mean Worker CPU, and median total latency for each population. It did not always win at p95. For normal durations in declaration order, gzip had a p95 of 184.68 ms against 292.12 ms for compact. There are only 72 client observations per row on a single network path.

### How much of the CPU gain comes from the format?

Each ratio divides the first arm's sampled mean Worker CPU by the second arm's. Only the first comparison holds JSONL bytes constant.

| Population | JS / Wasm JSONL | Wasm JSONL / Compact | JS / Compact |
| --- | ---: | ---: | ---: |
| Normal, declared | 5.12× | 2.20× | 11.28× |
| Normal, rotating | 4.13× | 3.07× | 12.71× |
| Long, declared | 5.29× | 2.15× | 11.36× |
| Long, rotating | 4.31× | 3.05× | 13.14× |

The JS-to-compact ratio exceeded 10× in 15 of 16 individual run and population comparisons. Long durations in declaration order reached 9.88× in the second run. The aggregate gain includes both changing the wire format and selecting a specialized reducer. An [earlier experiment with compact bytes on both sides](histogram.md) found a smaller CPU gap between JS and Wasm. This trial does not establish a general 10× advantage for Wasm or JSON parsing.

### Paired elapsed time

The client uses the [randomized schedule](shared.md#experiment) from the single-origin trial. Each quartet sends each format once per burst. Each socket handles every format once over a four-burst rotation. First subtract the control's elapsed time from the treatment's within the burst, averaging the two lanes per arm at eight clients. Then average the four differences in the rotation. These are medians of the 12 rotation averages per population. Negative differences favor the treatment. These estimates can differ from subtracting independent medians, particularly for long tails.

| Population | gzip minus Wasm JSONL (ms) | Compact minus Wasm JSONL (ms) | Compact minus gzip (ms) |
| --- | ---: | ---: | ---: |
| Normal, declared | −288.93 | −331.68 | −51.27 |
| Normal, rotating | −288.67 | −341.09 | −61.51 |
| Long, declared | −331.79 | −377.99 | −46.51 |
| Long, rotating | −304.12 | −379.00 | −66.26 |

Compact finished sooner than gzip in all 48 complete rotations. Both finished sooner than raw Wasm JSONL in every rotation. Switching only the JSONL reducer from JS to Wasm improved the rotation average in 22 of 48 cases. The large transfer savings matter on this path. An application with smaller payloads, lower network latency, or a producer that already stores JSONL should measure its own break-even point.

## Decision

For controlled producers sending large batches with this schema, expose compact as an opt-in transport and preserve JSONL interoperability. Prefer gzip when callers can compress existing JSONL but cannot adopt the binary schema and transfer time dominates. Budget for the extra encoding and decompression CPU. Use uncompressed JSONL for the lowest Worker CPU among the two JSONL transports. This trial leaves the production routes unchanged.

## Reproduce

Run the offline report from the repository root.

```sh
node bench/groups/format-report.js
```

With [Akashi configured](../../examples/events/README.md#run-locally), build the Worker and exercise valid, malformed, oversized, and interleaved bodies.

```sh
npm run build:groups:formats
node --test test/group-formats.test.js
```

The [staging instructions](../staging/README.md#compare-producer-formats-on-one-origin) cover the local process trial and the Cloudflare comparison.
