# Four-byte records with a duration extension

The compact format reduced upload size and client median latency on both tested distributions. The fixed eight-byte decoder still used less Worker CPU in the comparison with Hono JS. We kept both binary layouts experimental. The existing JSONL API is unchanged.

## Record layout

Each little-endian header is a 32-bit word. Bits are numbered from the least significant bit.

| Bits | Meaning |
| --- | --- |
| 0–15 | Unsigned status |
| 16 | Cached flag |
| 17–30 | Low 14 bits of duration in milliseconds |
| 31 | A second word follows |

Durations from 0 through 16,383 need only the header. Larger durations append the upper 18 bits as a little-endian word between 1 and 262,143. For example, an uncached status 200 with a duration of 16,384 ms encodes as `c8 00 00 80 01 00 00 00`. The [producer](wire-inputs.js) preserves all unsigned 16-bit statuses, both flag values, and all unsigned 32-bit durations. It reserves eight bytes per row and returns the used prefix. Savings in bytes sent do not reduce that initial allocation.

The [reader](wire.js) can identify a header split from its extension by testing the last bit of a full window. Only a header can have bit 31 set. The reader leaves that word for the next window. Incomplete words, missing extensions, zero extensions, and extensions above the maximum produce HTTP 400. The [Rattle reducer](compact.rt) validates every extension and skips the row's group updates because its duration exceeds every threshold. A compile-time assertion checks that assumption. The record total includes extended rows.

## Two distributions

Both datasets use the same 16,384 records per format, the same seeded generator, and the [16 cumulative thresholds](wire.md). We changed the probability of drawing a duration from the full unsigned range from one in 32 to one in two. The remaining durations are between 0 and 192 ms. These are synthetic stress cases. General-purpose JSON documents may have different compression ratios.

| Distribution | Extended records | Compact bytes | Fixed bytes | gzip bytes | JSONL bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 535 (3.27%) | 67,676 | 131,072 | 84,788 | 779,433 |
| Long | 8,131 (49.63%) | 98,060 | 131,072 | 121,235 | 834,987 |

Compact saved 20.2% and 19.1% against level 1 gzip. Every row requiring an extension costs the same eight bytes as the fixed format. The [client measurements](../results/group-compact-encode.json) start from typed objects and use Node.js 24.18.0 on the upload host. Each observation averages 16 encodes. The table shows median thread CPU in microseconds over 60 rotated rounds after 12 warm-ups.

| Distribution | Compact | Fixed | gzip including JSONL | JSONL |
| --- | ---: | ---: | ---: | ---: |
| Normal | 222.8 | 339.8 | 5,631.2 | 4,288.0 |
| Long | 370.5 | 386.3 | 6,945.8 | 4,646.9 |

## Independent JS and Wasm Workers

The [first](../results/group-compact-a4.json), [second](../results/group-compact-b8.json), [third](../results/group-compact-c8.json), and [fourth](../results/group-compact-d4.json) runs used 4, 8, 8, and 4 pooled HTTP clients through DFW on December 27, 2026. Both Workers used Hono. Each burst sent one format and distribution to one origin. Each run warmed every case at full concurrency, then rotated the four formats through each position over four rounds. Both the first distribution and first Worker alternated each round. All 1,920 requests matched the reference and invocation outcomes. All 1,536 timed requests reused connections and had no first-request flag.

We used 1,024–1,031 response bytes for timed calls and 1,032–1,039 bytes for warm-ups by appending spaces to the same JSON result. The [Analytics data](../results/group-compact-metrics.json) included 1,449 observations. Removing 320 warm-up observations left 1,129 timed samples, none with reported startup CPU. CPU and isolate memory use the reported sampling weights across both concurrency levels. Client medians include the entire request and response with a prebuilt body. They use 32 observations per row at four clients and 64 at eight. Analytics cannot be joined to individual client measurements.

### Normal durations

| Worker | Input | Client p50 at 4 / 8 (ms) | Samples | CPU mean / p50 / p95 (µs) | Memory p50 / p95 (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| JS | JSONL | 635.99 / 716.49 | 81 | 7,582.7 / 6,602 / 12,643 | 4.21 / 7.21 |
| JS | gzip | 125.73 / 159.68 | 80 | 8,426.6 / 7,578 / 14,354 | 4.50 / 7.66 |
| JS | Fixed | 145.49 / 193.72 | 72 | 1,542.6 / 1,054 / 2,888 | 4.40 / 7.21 |
| JS | Compact | 107.28 / 134.50 | 70 | 1,135.2 / 1,052 / 1,871 | 4.44 / 7.90 |
| Wasm | JSONL | 616.63 / 708.14 | 80 | 2,187.4 / 1,987 / 3,514 | 5.57 / 8.83 |
| Wasm | gzip | 120.42 / 151.95 | 84 | 4,762.4 / 4,548 / 7,968 | 6.34 / 9.41 |
| Wasm | Fixed | 144.52 / 197.34 | 64 | 803.6 / 752 / 1,208 | 5.57 / 8.58 |
| Wasm | Compact | 101.20 / 134.65 | 57 | 1,203.1 / 824 / 5,034 | 5.56 / 8.49 |

The largest mean CPU ratio was 9.44× from JS JSONL to Wasm fixed. JS JSONL to Wasm compact gave 6.30×. On the same compact input the Wasm median CPU was lower than JS, but its mean and p95 were higher. Four Wasm compact observations over 3 ms also reported at least 2.9 ms of GC time. We retained them in the results. These data cannot assign GC to a particular allocation.

### Frequent long durations

| Worker | Input | Client p50 at 4 / 8 (ms) | Samples | CPU mean / p50 / p95 (µs) | Memory p50 / p95 (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| JS | JSONL | 628.74 / 734.13 | 70 | 6,808.1 / 5,836 / 10,981 | 4.17 / 7.55 |
| JS | gzip | 166.50 / 192.43 | 78 | 8,893.4 / 8,145 / 13,132 | 4.55 / 7.82 |
| JS | Fixed | 161.72 / 176.36 | 70 | 1,199.1 / 1,019 / 2,227 | 4.35 / 7.69 |
| JS | Compact | 125.68 / 148.23 | 66 | 1,216.2 / 1,053 / 2,438 | 4.34 / 7.53 |
| Wasm | JSONL | 646.82 / 724.40 | 67 | 2,361.7 / 2,068 / 4,235 | 5.96 / 10.11 |
| Wasm | gzip | 150.12 / 178.76 | 75 | 4,914.2 / 4,838 / 8,068 | 5.81 / 11.07 |
| Wasm | Fixed | 150.77 / 188.38 | 55 | 852.0 / 811 / 1,224 | 6.03 / 9.65 |
| Wasm | Compact | 123.94 / 148.62 | 60 | 1,041.1 / 995 / 1,512 | 4.09 / 9.07 |

Compact beat gzip by burst median in 14 of 16 Wasm rounds with normal durations and 16 of 16 with frequent long durations. JS compact showed similar client medians. The upload path explains much of the improvement. All Wasm samples used one 64 KiB page. All routes within each deployment shared an isolate, so memory percentiles do not measure the cost of one decoder in isolation.

## Isolating the cost of decoding

The [lookahead decoder](lookahead.rt) reads two adjacent words whenever eight bytes remain. It checks the second word only when the first word requests an extension. The flag selects a four- or eight-byte advance. The remaining four-byte case is checked separately. Both decoders reject the same invalid inputs.

The [local benchmark](compact-kernel.js) keeps 4,000 records in Wasm memory and times only the exported reduction. It holds the number of records per call constant across layouts, excludes input copies, and checks the result and source bytes after every batch. We pinned Node.js to logical CPU 4 on Linux. The [samples](../results/group-compact-kernel.json) include 24 measured rounds after six warm-ups, with 1,024 calls per observation. Each decoder occupies every position equally across all six orders.

| Distribution | Extensions | Fixed ns/row | Compact ns/row | Lookahead ns/row | Median paired compact / lookahead |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 130 | 2.924 | 9.499 | 3.656 | 2.53× |
| Long | 1,996 | 3.167 | 13.377 | 4.128 | 3.12× |

The lookahead decoder beat the original compact decoder in all 48 local comparisons. The fixed decoder still had the lowest median CPU per record. This exercise uses a repeated memory region and excludes the HTTP reader, copying, response generation, and network delays.

## One Worker with three decoders

A second trial compared all three decoders inside one Wasm module on one origin. Both compact routes used the same request buffer. The [four](../results/group-lookahead-a4.json), [eight](../results/group-lookahead-b8.json), [eight](../results/group-lookahead-c8.json), and [four](../results/group-lookahead-d4.json) client runs rotated the six combinations through all positions and ordered neighbors. We verified 1,008 responses and invocation outcomes. All 864 timed requests used existing connections through DFW. Timed responses used 1,024–1,029 bytes and warm-ups used 1,030–1,035 bytes.

Compare the three decoders within this trial. The two deployments in the earlier trial ran at a different time with a different mix of inputs. Their JS measurements cannot establish a speedup for this deployment.

The [323 Analytics observations](../results/group-lookahead-metrics.json) included 66 warm-ups. All 257 remaining observations reported zero startup CPU. The table combines the concurrency levels for weighted CPU and memory. The two client p50 columns use 48 and 96 timed calls per input, respectively.

| Distribution | Decoder | Client p50 at 4 / 8 (ms) | Samples | CPU mean / p50 / p95 (µs) | Memory p50 / p95 (MiB) |
| --- | --- | ---: | ---: | ---: | ---: |
| Normal | Fixed | 187.93 / 240.45 | 48 | 714.7 / 684 / 1,099 | 4.13 / 7.17 |
| Normal | Compact | 113.28 / 158.64 | 37 | 808.1 / 801 / 1,091 | 3.77 / 7.99 |
| Normal | Lookahead | 112.59 / 159.23 | 47 | 728.2 / 739 / 927 | 3.95 / 9.63 |
| Long | Fixed | 192.25 / 250.11 | 40 | 712.9 / 708 / 1,022 | 4.72 / 8.47 |
| Long | Compact | 151.88 / 204.30 | 42 | 1,015.3 / 997 / 1,397 | 4.41 / 9.31 |
| Long | Lookahead | 142.31 / 199.85 | 43 | 775.3 / 681 / 1,434 | 4.76 / 8.51 |

Lookahead reduced weighted mean CPU relative to the original compact decoder by 9.9% for normal durations and 23.6% for frequent long durations. It won three of four runs on the normal distribution and all four on long durations. The improvement was smaller than the local kernel result. The normal compact and lookahead client medians differed by less than 1 ms at each concurrency. Memory p95 went up in one distribution and down in the other. The small sample counts warrant caution about tail percentiles.

## Decision and reproduction

For a controlled producer with typed telemetry and an upload bottleneck, favor compact records with lookahead. The smaller bodies retained most of the CPU efficiency of fixed records. The lookahead mean CPU exceeded fixed by 1.9% and 8.8% in the two distributions. Prefer fixed records for a simple decoder with the lowest measured mean CPU. Keep using JSONL when additional fields or compatibility matter. No trial here demonstrated a stable 10× mean CPU or client latency improvement. The [runtime follow-up](runtime.md) measures buffer reuse with independent compact JS and Wasm controls.

The [histogram study](histogram.md) keeps lookahead validation and changes how the reducer counts matching durations. It includes a separate measurement of the input copy.

Run the reports offline from the repository root. The first report also prints the local kernel results. For a new kernel trial, use `npm run bench:groups:compact:kernel`. See the [two-Worker](../staging/README.md#compare-compact-records) and [single-Worker](../staging/README.md#compare-the-decoders-on-one-worker) procedures for live trials.

```sh
node bench/groups/wire-report.js --compact
node bench/groups/wire-report.js --lookahead
```

The [tests](../../test/group-wire.test.js) independently decode complete records, exercise a split extension at a window boundary, compare both Wasm decoders against all prefixes and all 7,168 single-byte substitutions of a 28-byte fixture, and verify the HTTP error paths and response labels.
