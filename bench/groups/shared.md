# JSONL latency and boundary cost on one origin

On one origin, Hono JS used **5.96× and 4.60×** the sampled CPU of generated SIMD. Ordered lost its consistent client latency lead. The client spent most of its time writing the upload.

## Experiment

The [previous comparison](generated.md) used four different origins, one per Worker. Ordered had the lowest median client latency despite using more sampled CPU than generated SIMD. This trial sends competing implementations through the same origin in the same burst. It also separates the cost of writing bytes to Wasm memory from the cost of calling an export.

The [shared Worker](shared.js) uses one Hono application per treatment, a single 50,462-byte Wasm module, one 64 KiB linear memory per isolate, and one reusable BYOB buffer. Only synchronous work touches shared Wasm memory. Each request owns its totals until the report is rendered. All treatments receive the same 16,384 records and produce the same 986-byte JSON report before diagnostic padding.

Both layouts use the long duration distribution. Declared keeps the schema order. Rotating cycles through all six permutations. The [fixtures](shared-inputs.js) preserve the values, LF offsets, and total size of 834,987 bytes. Each request reduced 26 windows.

- The implementation comparison runs Hono JS, ordered Wasm, handwritten SIMD, and generated SIMD.
- The boundary comparison runs generated SIMD alone, with 16 additional writes of each window, with 512 additional Wasm calls per window, and with both treatments. Every variant still performs the original copy, reduction, merge, and encoding.
- The [bridge](touch.rt) reads the real slice descriptor, adds the length and the first and last bytes, and returns one word. The caller reads and accumulates each result. This includes the loop, loads, and result handling in the call cost.

The [client](../staging/shared.js) keeps one socket pool per lane. Within each quartet of concurrent requests, each implementation runs once. Over four bursts each lane receives every implementation once. Each round shuffles the four combinations of layout and comparison, the lane assignments, the implementation order, and the order of the four bursts. Each run has four warm-up bursts and three timed rounds. The [checks](shared-stats.js) validate the recorded assignments before pairing.

## Local boundary replay

The [Node.js driver](shared-kernel.js) ran on logical CPU 2 with Node.js 26.13.1. It replayed the 26 preframed windows with the same Wasm input writes, reductions and JS merges. Timing excludes HTTP, framing, and final encoding. Each batch reduced 128 uploads and verified the bridge checksum and final report. Eight warm-up rounds preceded 24 measured rounds with balanced call order.

The [results](../results/group-shared-kernel.json) are median thread CPU in µs per upload. Each marginal cost averages paired differences with and without the other treatment. For example, the write effect is half the sum of `copy - base` and `both - call`. Compute these contrasts within each round before taking the median.

| Layout | Base | Extra writes | Extra calls | Both | Write effect | Call effect |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Declared | 369.43 | 528.44 | 451.00 | 607.33 | 159.52 | 84.40 |
| Rotating | 449.44 | 630.02 | 509.67 | 622.87 | 136.22 | 50.63 |

Dividing by 16 gives 8.5–10.0 µs per additional full upload copy. Dividing by 512 gives 0.10–0.16 µs for 26 additional bridge calls. Repeated writes to hot memory can cost less than the first write. These slopes cannot establish the savings from eliminating the first copy or fusing real reductions.

## Cloudflare Workers

The four runs on December 27, 2026 used [four](../results/group-shared-a4.json), [eight](../results/group-shared-b8.json), [eight](../results/group-shared-c8.json), and [four](../results/group-shared-d4.json) simultaneous clients through DFW. All 1,248 responses matched the expected reports and invocation outcomes. All 1,152 timed requests reused connections, 1,142 reused the spare buffer, and none carried the first-request flag.

The diagnostic Worker appends 1–32 ASCII spaces to each JSON response. That gives each layout, treatment, and warm-up combination a unique response size. The [920 Analytics samples](../results/group-shared-metrics.json) included 80 warm-ups and 840 timed observations. No timed observation recorded startup CPU. Every sample fit a unique run with no extra clock tolerance. Analytics cannot identify individual client requests. CPU and memory use sample interval weights. Counts are unweighted.

Isolate memory was 3.98 MiB at p50 and 4.29 MiB at p95 across the timed samples. JS and Wasm share this isolate, including the Wasm page and reusable buffers. Use [independent deployments](generated.md#cloudflare-workers) to compare their memory footprints.

### CPU and client time

Each row has 72 timed client requests. CPU and GC columns are sampled means. The client columns show separate medians in milliseconds, so the columns need not sum to the total.

| Layout | Implementation | Samples | CPU (µs) | GC (µs) | Client write | Header wait | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Declared | JS | 72 | 10,008.8 | 827.3 | 458.36 | 89.19 | 556.95 |
| Declared | Ordered | 58 | 2,728.2 | 12.2 | 429.43 | 81.61 | 528.10 |
| Declared | Handwritten | 55 | 1,518.3 | 12.3 | 456.69 | 82.45 | 545.77 |
| Declared | Generated | 55 | 1,678.1 | 0.0 | 471.46 | 85.61 | 562.35 |
| Rotating | JS | 69 | 9,417.3 | 617.3 | 470.48 | 86.24 | 565.55 |
| Rotating | Ordered | 59 | 3,039.8 | 12.9 | 458.78 | 79.51 | 555.09 |
| Rotating | Handwritten | 51 | 2,768.6 | 0.0 | 441.90 | 83.80 | 536.79 |
| Rotating | Generated | 50 | 2,047.3 | 9.5 | 439.08 | 79.03 | 527.38 |

JS used **5.96×** the sampled CPU of generated SIMD in declaration order and **4.60×** with rotating keys. Handwritten SIMD used the least CPU on declared input. Generated SIMD used the least on rotating input. Each of these rankings held in all four runs.

The median of the per-request write share was **83.37%** across the 576 implementation requests. The client measures from socket readiness through the HTTP request's finish event. This includes local transport buffering and backpressure. The edge can still be receiving data after the event. The interval to response headers also includes network transit, queuing, and server work. It cannot isolate Worker CPU. Median total time was 543.45 ms. Reading the reply after headers took a median 0.17 ms.

### Matching requests by burst and socket

Take the median for each arm within a burst and subtract the control from generated SIMD. With eight clients each median averages two observations. Then average the four differences in a complete rotation so each socket contributes equally to each arm. A negative difference favors generated SIMD. The table shows medians of the 48 burst differences and the 12 rotation averages per layout. This pairing can change the ranking from the individual medians above.

| Layout | Control | Burst gap (ms) | Rotation gap (ms) | Faster rotations |
| --- | --- | ---: | ---: | ---: |
| Declared | JS | −22.49 | −6.27 | 9/12 |
| Declared | Ordered | +6.45 | +4.64 | 5/12 |
| Declared | Handwritten | +5.72 | −6.04 | 7/12 |
| Rotating | JS | −21.94 | −21.27 | 10/12 |
| Rotating | Ordered | −18.74 | −1.51 | 7/12 |
| Rotating | Handwritten | −10.71 | +4.04 | 6/12 |

The large latency advantage previously observed for ordered did not persist. The sign of its rotation gap against generated SIMD changed between four and eight clients for both layouts. This experiment also changed the distribution for declared input, diagnostic response handling, and concurrency inside the Worker. It cannot attribute the earlier gap to a single cause.

### Amplifying boundary costs

The same factorial contrasts as in the local replay use the sampled CPU means below. All values are µs per request. The interaction is `both - copy - call + base`.

| Layout | Base | Extra writes | Extra calls | Both | Write effect | Call effect | Interaction |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Declared | 1,731.88 | 1,886.38 | 1,837.13 | 2,160.23 | 238.79 | 189.55 | 168.60 |
| Rotating | 2,187.44 | 2,376.95 | 2,159.78 | 2,809.27 | 419.50 | 202.33 | 459.98 |

These cloud differences are noisy. For example, the declared write effect ranged from −207 to +460 µs across runs. Rotating had an interaction larger than either main effect. Dividing the pooled write effects by 16 gives about 15–26 µs per additional body copy as a scale estimate only. Even 13,312 extra calls per request produced a pooled effect around 200 µs. The trial provides little support for pursuing a tenfold improvement through copy elimination or call batching alone.

## Decision

Keep the production bindings unchanged. For CPU, keep generated SIMD available for varying layouts. For end-to-end latency, prioritize a comparison of upload sizes and streaming decompression on the same origin. Measure compression time at the producer and keep the original JSONL route as the control. A single client location and four runs do not establish a universal latency ranking.

The [producer format study](formats.md) measures encoding time, streaming gzip decompression, and compact records on the same origin.

## Reproduce

Run the checked-in comparison offline.

```sh
node bench/groups/shared-report.js
```

With [Akashi configured](../../examples/events/README.md#run-locally), repeat the tests and local boundary replay. Choose an available CPU on Linux.

```sh
npm run build:groups:shared
node --test test/group-shared.test.js
mkdir -p build/group-shared
taskset -c 2 node bench/groups/shared-kernel.js > build/group-shared/kernel.json
node bench/groups/shared-report.js build/group-shared --kernel
```

The [staging guide](../staging/README.md#randomize-grouped-reports-on-one-origin) covers local workerd verification and the Cloudflare trial.
