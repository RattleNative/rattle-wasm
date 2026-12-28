# Generating SIMD from grouped report schemas

On the same JSONL inputs, Hono JS used **5.16×** the sampled mean Worker CPU of generated SIMD in declaration order and **4.06×** with rotating keys. Median isolate memory was 3.38 MiB for JS and 1.72 MiB for generated SIMD. Ordered had the lowest median client latency.

## What changed

The [schema option](../../examples/groups/README.md#generate-simd-field-checks) generates a JSON Lines scanner from the predicate keys, Boolean value, integer bounds, measurement key, and cumulative ranges. Reordering the three fields preserves both the wire format and the report. Existing declarations keep their previous behavior.

The [Rattle scanner](../../examples/events/simd.rt) tries a fixed layout when the Boolean key fits in seven bytes and the integer key fits in nine. It checks the literal Boolean, commas, and three predicate digits at known offsets. For other orders or widths, a loop compares each quoted key and colon against three compile-time vectors. A bit per field rejects duplicate keys. All three members and both separators must match. A short window, extra field, escape, or unsupported delimiter leaves the entire row for the ordered matcher.

The probe accepts LF immediately after the closing brace or verified space padding through byte 63 followed by LF at byte 64. A hit increments one counter. The [histogram scan](../../examples/groups/frequencies.rt) derives all 16 sets of statistics once per window, ignoring the extra counter for excluded rows. The tested latency report uses 644 bytes of counters. Both the generated and handwritten variants include this optimization, so their ratios against ordered include aggregation as well as scanning.

The [direct probe tests](../../test/group-generated.test.js) cover 2,160 hits across two other schemas, including a true predicate, non-hundred boundaries, one and four groups, and three 13-byte names sharing a prefix. Tests check consumed bytes and selected counters independently of the final report. The [differential checks](../../test/line-comparator.js) compare all 65 result words against ordered across 101,888 byte substitutions, every prefix of eight fixtures, malformed lines, and mixed fallback behavior.

## Inputs and controls

All four [Hono Workers](runtime.js) serve `POST /events`. For each input they receive identical bytes, use the same four-window BYOB reader with one spare, and return the same unpadded report of uncached 2xx durations. JS uses JSON.parse and cumulative bins. Ordered uses the existing Akashi ordered matcher. Handwritten uses the [fixed latency probe](lines.rt) with Akashi fallback. Generated uses the [same schema](generate.js) as ordered with `, simd`.

The three Wasm Workers use the same 50,338-byte module with one 64 KiB initial page. Selecting just the generated report and JSON encoder produces 36,091 bytes, compared with 32,531 for ordered alone with the encoder.

The [local cases](line-inputs.js) include normal, mixed (one in eight reversed), reversed, and padded layouts of the same rows. Long uses more large unsigned durations. Rotating cycles through all six key orders on the long rows, preserving every value and LF offset. The [cloud inputs](runtime-inputs.js) are normal and rotating, recorded as `normal` and `long` respectively. The cloud pair changes both layout and duration distribution. Compare local long with rotating to isolate the effect of order.

## Resident Wasm

The [kernel driver](lines-kernel.js) uses Node.js 26.13.1 on logical CPU 2. It rotates all six call orders over six warm-ups and 18 measured rounds. Each batch runs 1,024 reductions on 500 resident rows. It verifies all result words and unchanged input outside the timed region. The [measurements](../results/group-generated-kernel.json) show median thread CPU in ns per row and median within-round speedup over ordered.

| Layout | Ordered | Handwritten | Generated | Ordered / generated |
| --- | ---: | ---: | ---: | ---: |
| Normal | 31.18 | 7.46 | 11.71 | 2.54× |
| Long | 33.13 | 7.78 | 11.70 | 2.83× |
| Mixed | 31.19 | 11.69 | 13.65 | 2.29× |
| Reversed | 42.89 | 42.89 | 23.40 | 1.84× |
| Padded | 36.04 | 7.80 | 13.65 | 2.64× |
| Rotating | 40.93 | 38.96 | 19.50 | 2.10× |

Generated beat ordered in all 18 rounds for each layout. Handwritten was faster on the three declaration-order cases and on mixed. Its median cost increased fivefold from long to rotating. Generated increased by 67%.

## Local HTTP

The [Linux driver](../group_runtime.py) pinned workerd 2026-12-16 to CPU 4 and the client to CPU 7. Each request carried 16,384 records. Each of 384 processes handled 48 warm-ups and 96 timed requests, for 55,296 verified responses. With eight clients the driver paused after 4,096 bytes for 5 ms to force overlap. All variants reused their spare 768 times per serial case and 96 times per eight-client case.

Each cell gives median main-thread CPU in µs per request and median process peak RSS in MiB over [eight rotated rounds](../results/group-generated-local.json). RSS includes startup. We repeated the trial after a coverage run overlapped the first attempt. Other work still ran on the shared host, so interpret small differences cautiously.

| Layout | Clients | JS | Ordered | Handwritten | Generated |
| --- | ---: | ---: | ---: | ---: | ---: |
| Normal | 1 | 3,205.3 / 82.47 | 1,042.0 / 82.17 | 577.9 / 82.11 | 746.8 / 81.92 |
| Normal | 8 | 3,427.1 / 106.53 | 1,500.2 / 95.91 | 853.1 / 94.43 | 1,007.5 / 95.54 |
| Long | 1 | 4,301.8 / 82.39 | 1,427.1 / 82.45 | 778.9 / 81.83 | 924.2 / 81.71 |
| Long | 8 | 3,510.0 / 109.06 | 1,466.9 / 98.01 | 820.3 / 96.94 | 942.5 / 96.79 |
| Mixed | 1 | 4,173.4 / 82.47 | 1,483.5 / 82.65 | 893.1 / 82.39 | 917.8 / 82.27 |
| Mixed | 8 | 3,984.3 / 106.25 | 1,622.8 / 96.01 | 1,164.8 / 95.69 | 1,153.0 / 95.57 |
| Reversed | 1 | 4,779.1 / 82.42 | 2,007.9 / 82.27 | 2,079.2 / 82.74 | 1,457.9 / 81.96 |
| Reversed | 8 | 4,201.8 / 107.40 | 1,868.1 / 95.70 | 1,923.2 / 95.98 | 1,405.4 / 96.04 |
| Padded | 1 | 3,823.5 / 83.23 | 1,448.2 / 82.79 | 975.7 / 81.97 | 872.3 / 82.21 |
| Padded | 8 | 3,596.2 / 108.93 | 1,676.6 / 97.83 | 861.8 / 96.77 | 969.4 / 96.32 |
| Rotating | 1 | 4,264.8 / 82.62 | 1,511.4 / 82.67 | 1,379.7 / 82.67 | 1,129.8 / 82.28 |
| Rotating | 8 | 4,574.5 / 109.48 | 1,642.5 / 97.87 | 1,542.1 / 97.50 | 1,248.8 / 97.63 |

Generated used less CPU than ordered in 95 of 96 paired rounds. The median within-round reduction on rotating input was 32.6% for one client and 22.8% for eight.

## Cloudflare Workers

Four temporary Workers ran through DFW on December 27, 2026. Each burst used [four](../results/group-generated-a4.json), [eight](../results/group-generated-b8.json), [eight](../results/group-generated-c8.json), or [four](../results/group-generated-d4.json) clients in successive runs. Every Worker occupied every position once per input per run. Normal bodies were 779,433 bytes and rotating bodies were 834,987 bytes. All 960 responses and invocation outcomes passed. All 768 timed requests reused connections. One had a first-request flag.

The [888 Analytics samples](../results/group-generated-metrics.json) include 182 warm-ups and 706 timed observations, distinguished by natural response sizes. Two samples from the last burst fall in the second starting 27 ms after the client finished. We allow that clock difference and require a unique run per sample. Runs were more than 25 seconds apart. Individual samples cannot be paired with individual client requests.

CPU and isolate memory use sampling interval weights across both concurrency levels. Counts are unweighted. Excluding the one timed startup changes JS mean CPU for rotating from 8,415.4 to 8,326.5 µs. Each client median includes sending a prebuilt upload and reading the reply across 96 requests.

| Layout | Worker | Samples | CPU mean / p50 / p95 (µs) | Memory p50 / p95 (MiB) | Client p50 (ms) |
| --- | --- | ---: | ---: | ---: | ---: |
| Normal | JS | 93 | 8,077.4 / 6,926 / 14,293 | 3.38 / 4.01 | 526.00 |
| Normal | Ordered | 83 | 2,484.8 / 2,287 / 3,575 | 1.72 / 2.13 | 406.14 |
| Normal | Handwritten | 92 | 1,462.1 / 1,396 / 2,193 | 1.72 / 2.11 | 476.30 |
| Normal | Generated | 83 | 1,565.0 / 1,476 / 2,478 | 1.72 / 2.66 | 509.73 |
| Rotating | JS | 93 | 8,415.4 / 7,056 / 14,496 | 3.38 / 4.26 | 546.06 |
| Rotating | Ordered | 86 | 3,120.4 / 2,763 / 4,505 | 1.72 / 2.39 | 428.39 |
| Rotating | Handwritten | 96 | 2,744.9 / 2,459 / 4,632 | 1.72 / 1.99 | 497.26 |
| Rotating | Generated | 80 | 2,071.1 / 1,790 / 3,242 | 1.72 / 2.40 | 524.87 |

Generated reduced sampled mean CPU by 37.0% and 33.6% relative to ordered and won both comparisons in every run. Against handwritten it used 7.0% more CPU on normal and 24.5% less on rotating. It won the latter in all four runs. JS recorded mean GC times of 415.2 and 417.9 µs. No timed Wasm sample reported GC time.

All Wasm approaches showed similar median isolate memory. Generated had higher p95 memory than handwritten on both inputs. Ordered had the lowest median client latency on both, with generated trailing by 103.59 and 96.48 ms. Four origins on one network path leave upload and routing effects unresolved.

## Decision

Use the generated option for a supported report when key order varies and Worker CPU matters. Keep the handwritten scanner as a control for stable layouts. The observed CPU savings over Hono JS fall short of 10× and depend on the workload. Before changing the default, repeat the comparison with randomized variant assignment behind a shared origin and measure upload time separately.

The [shared-origin follow-up](shared.md) rotates all four implementations across the same sockets and measures the marginal cost of extra copies and calls.

## Reproduce

Run these offline reports from the repository root.

```sh
node bench/groups/lines-report.js --generated
node bench/groups/runtime-report.js --generated
```

With [Akashi configured](../../examples/events/README.md#run-locally), rebuild the module, check the probes, and repeat the resident trial. Select an available CPU on Linux.

```sh
npm run build:groups:generated
node --test test/group-generated.test.js
taskset -c 2 node bench/groups/lines-kernel.js --generated > build/generated-kernel.json
node bench/groups/lines-report.js --generated build/generated-kernel.json
```

See the [staging instructions](../staging/README.md#compare-generated-simd-with-rotating-keys) for local HTTP and Cloudflare runs.
