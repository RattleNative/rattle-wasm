# Reusing a Worker upload buffer

For the [compact telemetry format](compact.md), reusing a single read buffer and leaving the last suffix in place lowered **mean Worker CPU by 10.2% and 11.2%** on the two tested distributions. Median isolate memory fell from 2.13 and 2.32 MiB to 1.71 MiB. Each Worker had its own deployment. The two Wasm Workers used identical modules.

The largest combined change, from Hono JS with JSONL to Wasm with compact input and reuse, reduced mean CPU by a factor of **11.80** for normal durations and **9.82** for frequent long durations. Holding both the compact format and read policy constant gave **2.32×** and **1.94×** for Wasm over JS. The data do not support a consistent 10× speedup.

## Where the bytes go

The [runtime adapter](runtime.js) reserves one buffer per isolate for a hinted upload of at least two 32,192-byte windows. A Workers BYOB reader can borrow the cleared four-window buffer or allocate one on a miss. One outstanding read owns that reservation. Overlapping requests follow the existing length-based sizing rules. An error releases the reservation even when a stream has already transferred the buffer. Only a successfully returned buffer of exactly 128,768 bytes can be saved. The adapter clears it before reuse.

The [window reader](../../worker/windows.js) accepts an opt-in `finalView` setting. On the last BYOB read it returns the remaining bytes at their current offset. Earlier reads still move partial records to make room for the next read. The caller must respect the returned byte offset. Default behavior stays unchanged for existing consumers.

The [transfer tests](../../test/group-runtime.test.js) instrument the typed-array writes with the actual Wasm reducer. The read lengths include one extra byte in the original adapter so a short Workers read can establish EOF. Content length only influences allocation. Framing still checks the bytes received.

| Input | Original initial allocation | JS suffix bytes moved before / after | Bytes copied into Wasm per call in both versions |
| --- | ---: | ---: | --- |
| Normal | 67,677 | 3,296 / 0 | 32,192 + 32,188 + 3,296 |
| Long | 98,061 | 1,484 / 0 | 32,192 + 32,192 + 32,192 + 1,484 |

Each compact byte still enters Wasm once. The [direct-read experiment](../byob/README.md) found both runtimes rejected a Wasm-backed BYOB destination. A pool hit avoids a new initial backing allocation. It still costs one retained 128,768-byte buffer, clearing that storage, and creating views. A cold miss allocates more bytes than the original reader for these bodies. The experiment measures both changes together.

## Cloudflare Workers

On December 27, 2026 the upload client sent four runs through DFW with [4](../results/group-runtime-a4.json), [8](../results/group-runtime-b8.json), [8](../results/group-runtime-c8.json), and [4](../results/group-runtime-d4.json) concurrent requests per burst. Each origin occupied every position once per distribution over four timed rounds. The first distribution alternated. All 960 requests matched the independent reference and invocation outcomes. All 768 timed requests reused a connection and none reported an isolate's first request.

The [fixtures](runtime-inputs.js) contain 16,384 rows. Normal and long inputs require extensions in 3.27% and 49.63% of compact records. For each distribution, all four Workers return the same unpadded report. Warm-ups change every other status to 500 while preserving input length. The four natural response sizes separate warm-ups from timed cases in Analytics without reading back and padding a response.

| Worker | Input | Handler |
| --- | --- | --- |
| jsrows | JSONL | Hono JS with the existing JSONL reader and cumulative aggregation |
| jscompact | Compact | Hono JS with the single reservation and final view |
| wasmbase | Compact | Hono and Wasm lookahead with length-based sizing and suffix movement |
| wasmpool | Compact | Hono and Wasm lookahead with the single reservation and final view |

Each compact JS and pooled Wasm request reported a buffer hit on all 192 timed calls per Worker. Every original Wasm call reported a sized allocation. The JSONL Worker used its existing large-body spare on 186 of 192 calls. This counts the initial application read buffer only. The [721 Analytics observations](../results/group-runtime-metrics.json) contain 167 warm-ups and 554 timed samples. None of the timed samples reported startup CPU. CPU, GC time, and memory below use sampling interval weights across both concurrency levels. The sample counts are unweighted. Analytics cannot match individual samples to the client's buffer observations.

| Distribution | Worker | Samples | CPU mean / p50 / p95 (µs) | Mean GC (µs) | Memory p50 / p95 (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| Normal | jsrows | 78 | 7,767.3 / 6,968 / 13,627 | 370.0 | 3.38 / 5.38 |
| Normal | jscompact | 76 | 1,527.5 / 1,143 / 4,454 | 72.9 | 1.88 / 2.38 |
| Normal | wasmbase | 63 | 733.2 / 701 / 1,066 | 0.0 | 2.13 / 3.87 |
| Normal | wasmpool | 64 | 658.4 / 610 / 985 | 0.0 | 1.71 / 1.73 |
| Long | jsrows | 76 | 7,758.4 / 6,657 / 11,832 | 414.6 | 3.38 / 5.38 |
| Long | jscompact | 71 | 1,533.0 / 1,344 / 2,958 | 93.3 | 1.88 / 2.38 |
| Long | wasmbase | 66 | 889.9 / 859 / 1,277 | 0.0 | 2.32 / 4.58 |
| Long | wasmpool | 60 | 789.9 / 732 / 1,188 | 0.0 | 1.71 / 1.73 |

Both Wasm variants reported one 64 KiB linear memory page and zero GC time in the timed sample. This limits what we can infer about GC savings. Memory covers the isolate. The pooled Wasm variant lowered mean CPU in three of four runs for each distribution. In the last run it used 662.0 versus 660.5 µs for normal durations and 809.3 versus 782.6 µs for long durations.

Client timing starts with prebuilt bodies and ends after reading the response. Each cell contains the median and p95 in milliseconds over 96 timed requests. Different origins and a single network path limit comparisons of small differences.

| Distribution | jsrows | jscompact | wasmbase | wasmpool |
| --- | ---: | ---: | ---: | ---: |
| Normal | 547.17 / 660.47 | 137.55 / 226.66 | 135.21 / 278.23 | 128.82 / 254.76 |
| Long | 577.98 / 704.26 | 175.01 / 286.07 | 185.82 / 274.31 | 186.45 / 357.40 |

The long-input client p95 increased with reuse. These measurements show no reliable latency advantage from pooling by itself.

## Forced overlap on one isolate

A burst at the edge can spread across isolates or arrive in sequence. To test contention, the [Linux driver](../group_runtime.py) sent 4,096 bytes on every connection, waited 5 ms for eight-client bursts, then sent the remainder. It started a fresh workerd process for each Worker, distribution, client count, and round. We pinned workerd to logical CPU 4 and the client to CPU 7. Each process received 48 warm-up and 96 measured requests. All 18,432 responses across 128 processes passed.

The [local results](../results/group-runtime-local.json) show the median across eight rounds. CPU uses Linux main-thread scheduler time per measured request. Peak RSS covers the entire process, including startup and the runtime. It is a different metric from Cloudflare isolate memory.

| Input | Clients | Wasm CPU before / after (µs) | Peak RSS before / after (MiB) | Pooled hits |
| --- | ---: | ---: | ---: | ---: |
| Normal | 1 | 157.4 / 148.0 | 81.29 / 75.25 | 768 / 768 |
| Normal | 8 | 166.4 / 170.9 | 82.78 / 82.20 | 96 / 768 |
| Long | 1 | 164.9 / 152.6 | 83.76 / 76.03 | 768 / 768 |
| Long | 8 | 173.3 / 176.8 | 86.60 / 85.41 | 96 / 768 |

With forced overlap only one request per burst reused a buffer. Median CPU increased by about 2–3% and the RSS savings shrank. Keep the policy opt-in for workloads with evidence of repeat use. An application with many overlapping uploads should measure its hit rate and memory budget before enabling it.

The [adaptive pool study](pool.md) follows up with a hard byte budget and automatic shrinkage after bursts.

The [duration histogram study](histogram.md) keeps the single slot and compares two reducers using the same Wasm module.

## Reproduce

Run `node bench/groups/runtime-report.js` to check the recorded runs, print the per-concurrency breakdown, and reproduce the local medians. Run `node --test test/group-runtime.test.js` after `npm run build:groups:lookahead` for the transfer checks. The [staging instructions](../staging/README.md#compare-runtime-buffer-policies) cover the four bundles, local workerd measurements, and another live trial.
