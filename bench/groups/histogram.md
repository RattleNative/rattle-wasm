# Counting compact durations before aggregation

On Cloudflare the histogram reduced sampled mean CPU by **10.9% for normal durations** and **3.9% for frequent long durations** compared with lookahead using identical compact records. Median isolate memory was nearly unchanged and p95 rose slightly. Small batches and mostly excluded rows still favor the simpler reducer.

## What changed

The [lookahead reducer](lookahead.rt) updates count, sum, minimum, and maximum in one of 16 disjoint bins for each qualifying record. It then merges the bins into cumulative ranges. The [histogram reducer](histogram.rt) instead increments one counter for each record. An ascending pass over durations 0 through 159 ms computes all four statistics and emits a cumulative result after each group of ten values.

The extra counter at index 160 collects rejected rows. These contribute to the record total only. The cached bit is part of the status comparison and the extension flag is part of the shifted duration. This places an extended duration outside the histogram even if its low bits are zero. Both reducers use the same canonical extension check. A partial word or an invalid extension fails the entire upload.

A full 32,192-byte window contains at most 8,048 compact records, so every counter fits in a u32. The array occupies 644 bytes of temporary storage within the existing Wasm page. It adds no persistent per-request state. A compile-time check limits the histogram to evenly spaced cumulative ranges covering at most 160 distinct durations. The JSONL routes and existing compact implementations keep their original behavior.

The [decoder tests](../../test/group-wire.test.js) compare all 65 result words with an independent decoder. They cover every byte prefix and 7,168 single-byte substitutions of a 28-byte fixture, every in-range duration, predicate boundaries, a full window of identical rows, and malformed uploads crossing a window boundary. The tests verify unchanged input bytes and one 64 KiB memory page.

## Local kernel and input copy

The [kernel benchmark](histogram-kernel.js) runs both exports from the same module with input already in linear memory and again with a fresh `Uint8Array.set` before every call. Four methods rotate through all positions over four warm-up and 16 measured rounds. Each timed batch uses thread CPU and checks its final result and source bytes. A separate loop times the repeated copy alone because subtracting two batch timings can obscure a small difference. The [recorded trial](../results/group-histogram-kernel.json) used Node.js 26.13.1 on logical CPU 4.

The two method columns include the copy and show median nanoseconds per record. Speedup is the median of within-round lookahead CPU divided by histogram CPU. The last column is the median isolated copy time for the entire window.

| Input | Records | Bytes | Lookahead | Histogram | Speedup | Histogram wins | Copy ns/window |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Normal | 32 | 132 | 5.494 | 5.994 | 0.92× | 2/16 | 7.0 |
| Normal | 256 | 1,056 | 3.764 | 2.872 | 1.30× | 16/16 | 9.8 |
| Normal | 1,024 | 4,212 | 3.620 | 2.497 | 1.45× | 16/16 | 31.4 |
| Normal | 4,000 | 16,520 | 3.497 | 2.497 | 1.45× | 16/16 | 92.2 |
| Long | 32 | 204 | 4.994 | 5.993 | 0.83× | 0/16 | 7.0 |
| Long | 256 | 1,544 | 3.115 | 2.809 | 1.09× | 16/16 | 14.4 |
| Long | 1,024 | 6,204 | 2.872 | 2.496 | 1.15× | 16/16 | 34.6 |
| Long | 4,000 | 23,984 | 2.872 | 2.372 | 1.21× | 16/16 | 133.9 |
| All 159 ms | 4,000 | 16,000 | 4.489 | 2.620 | 1.71× | 16/16 | 89.3 |
| All 160 ms | 4,000 | 16,000 | 2.247 | 2.368 | 0.95× | 4/16 | 89.3 |
| All 16,384 ms | 4,000 | 32,000 | 2.369 | 2.372 | 1.00× | 5/16 | 297.5 |

At 4,000 records the normal and long copies alone took about 0.9% and 1.4% of the corresponding histogram time including the copy. These repeated writes use hot memory. The ratio does not include reading the upload, clearing the JS buffer, or returning the response. The histogram pays a fixed scan cost even for a 32-row batch. The all-excluded tests show why input size alone cannot predict a win.

## Whole requests in local workerd

Four independent Hono Workers returned identical unpadded reports. The [fixtures](runtime-inputs.js) use 16,384 events and 16 cumulative thresholds. Normal and long inputs require duration extensions for 3.27% and 49.63% of rows. JSONL bodies contain 779,433 and 834,987 bytes. Compact bodies contain 67,676 and 98,060 bytes. Both Wasm variants use the same 35,951-byte module, [single reusable read buffer](runtime.md), final view, output encoder, and window boundaries. Compact JS uses the same reader. JSONL JS uses the existing large-body spare. All three compact routes receive the same bytes.

The [Linux driver](../group_runtime.py) rotated Worker order over eight rounds per distribution and concurrency. Each of 128 workerd processes handled 48 warm-ups and 96 timed requests, for 18,432 verified responses. The client ran on CPU 7 and workerd on CPU 4. With eight clients the driver paused for 5 ms after sending the first 4,096 bytes on every connection to force overlap. Every Worker reused its read buffer on 768 of 768 serial requests per distribution and 96 of 768 overlapping requests.

Each policy column shows median main-thread CPU in µs per request and median peak process RSS in MiB. The last column counts rounds where the histogram used less CPU than lookahead. The [raw measurements](../results/group-histogram-local.json) include all rounds.

| Input | Clients | JSONL JS | Compact JS | Lookahead | Histogram | Wins |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Normal | 1 | 2,490.1 / 82.71 | 208.7 / 76.33 | 143.5 / 75.31 | 127.5 / 75.34 | 8/8 |
| Normal | 8 | 2,599.6 / 107.33 | 259.0 / 80.41 | 205.1 / 81.57 | 187.8 / 81.78 | 6/8 |
| Long | 1 | 2,584.9 / 82.54 | 258.3 / 76.36 | 145.6 / 76.01 | 140.6 / 75.99 | 5/8 |
| Long | 8 | 2,666.3 / 108.89 | 211.0 / 82.71 | 192.9 / 85.43 | 179.9 / 85.33 | 6/8 |

Median paired CPU savings over lookahead ranged from 3.7% to 11.2%. Median peak RSS differed by at most 0.21 MiB between the two Wasm versions. Local process RSS includes startup and is separate from the isolate memory measured below.

## Cloudflare Workers

Four temporary Workers served [four](../results/group-histogram-a4.json), [eight](../results/group-histogram-b8.json), [eight](../results/group-histogram-c8.json), and [four](../results/group-histogram-d4.json) concurrent clients per burst through DFW on December 27, 2026. Each Worker occupied every position once per distribution in each run. All 960 responses and invocation outcomes passed. All 768 timed requests reused connections and none reported an isolate's first request. Each Wasm Worker reused its buffer on 190 of 192 timed requests. Both JS Workers reused theirs on all 192.

The [Analytics results](../results/group-histogram-metrics.json) contain 747 observations. Natural response sizes separate 166 warm-ups from 581 timed samples. Each sample falls within a unique run without a clock adjustment. No timed sample reported startup CPU. CPU and isolate memory use sampling interval weights across both concurrency levels. Sample counts are unweighted. Client medians cover 96 timed requests per row, including upload and response transfer with prebuilt bodies. Analytics cannot identify individual client requests.

| Input | Worker | Samples | CPU mean / p50 / p95 (µs) | Memory p50 / p95 (MiB) | Client p50 (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| Normal | JSONL JS | 86 | 7,824.6 / 7,181 / 13,320 | 3.38 / 5.39 | 388.00 |
| Normal | Compact JS | 75 | 1,644.6 / 1,103 / 4,998 | 1.88 / 2.38 | 107.05 |
| Normal | Lookahead | 56 | 739.8 / 706 / 998 | 1.71 / 1.74 | 99.46 |
| Normal | Histogram | 65 | 659.2 / 634 / 1,024 | 1.71 / 1.93 | 104.70 |
| Long | JSONL JS | 89 | 6,922.3 / 5,905 / 10,869 | 3.38 / 4.39 | 398.53 |
| Long | Compact JS | 82 | 1,727.9 / 1,279 / 4,647 | 1.88 / 2.14 | 129.00 |
| Long | Lookahead | 61 | 817.3 / 742 / 1,358 | 1.72 / 1.83 | 127.21 |
| Long | Histogram | 67 | 785.1 / 758 / 1,255 | 1.71 / 1.92 | 120.60 |

Histogram mean CPU was 10.9% lower than lookahead for normal durations and 3.9% lower for long durations. It won four of four normal runs and three of four long runs. In the second long run the histogram used 839.0 µs against 792.1 µs for lookahead. Client latency and CPU p95 moved in opposite directions across distributions. These observations cover one network path and relatively few tail samples.

Both Wasm variants reported one linear memory page and zero GC time in all timed samples. Histogram p95 isolate memory exceeded lookahead by 0.19 and 0.09 MiB. The counter array fits in the existing page and the data cannot attribute these differences to the array. Compact JS reported nonzero GC time on 16 timed samples. The CPU comparisons include those samples.

## Decision

Consider the histogram for large compact batches with many events inside a narrow duration range. Keep lookahead available for small windows and mostly excluded events. The observed crossover depends on the data. This experiment leaves routing defaults unchanged.

On identical compact inputs, Hono JS used **2.49× and 2.20×** the histogram Worker's sampled mean CPU. Moving from JSONL JS to compact Wasm changed both the format and the computation, giving **11.87× and 8.82×**. Neither comparison demonstrates a consistent tenfold improvement. Every compact byte still crosses into Wasm once. Both implementations wrote 32,192 + 32,188 + 3,296 bytes for normal durations and 32,192 + 32,192 + 32,192 + 1,484 bytes for long durations. The measured cost of these copies gives little reason to change the shared memory interface for this workload.

The [JSON Lines study](lines.md) applies the same cumulative frequency scan to text records and measures both Akashi and Rason fallbacks.

## Reproduce

Run the two reports offline from the repository root.

```sh
node bench/groups/histogram-report.js
node bench/groups/runtime-report.js --histogram
```

Use `npm run test:groups` to build and test the reducers. For a new local kernel trial on Linux, select an available CPU and run the following commands. The [staging procedure](../staging/README.md#compare-compact-duration-histograms) covers the full HTTP and Cloudflare trials.

```sh
npm run build:groups:histogram
taskset -c 4 node bench/groups/histogram-kernel.js > build/histogram-kernel.json
node bench/groups/histogram-report.js build/histogram-kernel.json
```
