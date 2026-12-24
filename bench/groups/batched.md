# Four-row SIMD decoding and cumulative statistics

For this 16-threshold report, **eliminating repeated updates was more promising than batching decimal parsing**. At 256 KiB, cumulative bins reduced paired workerd CPU by 16.2% on declared rows and 14.1% on mixed rows. On Cloudflare, the sampled mean CPU with zero recorded startup fell by 6.6% and 17.5%, respectively. Batched decoding changed direction between environments for both layouts. Keep it experimental.

These are comparisons against the ordered Wasm kernel. All routes share the Hono adapter. This trial cannot establish a speedup over a JavaScript parser, a 10× improvement, or a general reduction in memory usage.

The [follow-up](prefix.md) enables cumulative bins automatically for eligible schemas. The benchmark here still forces direct updates for the ordered and batched controls.

## What changed

Three experimental routes share one Hono Worker, the same 42,119-byte Wasm module, and a reusable body reader. The staged bundle was 27.47 KiB compressed. Each request returns 16 groups with count, sum, minimum, and maximum. The input uses the existing [grouped latency schema](generate.js) and thresholds of 9, 19, …, 159 ms, each starting at zero.

- **Ordered** uses the generated [ordered matcher](ordered.md) and updates every matching group.
- **Batched** uses a [schema-specific recognizer](batched.rt) for compact rows with `cached: false`, a three-digit 2xx status, and a one- to three-digit duration. It checks keys and framing per row, gathers four measurements, validates the ASCII digits with a byte mask, and decodes the values with four-lane integer arithmetic. Each miss independently retries the ordered matcher. This measures both the specialized recognizer and SIMD conversion together. The range updates are identical to ordered.
- **Prefix** uses the same generated row reader as ordered. It [assigns each accepted value to one disjoint bin](prefix.rt) and merges adjacent bins once per Wasm input window. A 7 ms value updates one bin instead of 16. When the lower cumulative bin is nonempty, its minimum wins. An empty higher bin inherits the previous maximum. The merge uses the existing result buffer. A compile-time check requires evenly spaced cumulative thresholds starting at zero.

These paths all use the existing SIMD line scanner. They accept variable row sizes and final records without LF. No production routes or schema defaults changed. **Prefix requires a particular range shape.** The usual grouped schema still supports arbitrary overlapping ranges.

## Inputs and validation

Each [fixture](batched-inputs.js) uses 16 records per KiB. Declared rows are 64 bytes including LF. Mixed rows alternate between 56 and 72 bytes, reverse key order at indices divisible by five, and append a field at indices divisible by 13. The two layouts have identical values, record counts, byte counts, and expected statistics. Each group of three routes receives the same upload. The probe adds JSON whitespace to distinguish responses by byte count (1,024–1,029) in Analytics.

[Tests](../../test/group-batched.test.js) compare every result word with ordered after 65,536 byte substitutions, deletions, truncations, malformed rows, and incomplete batches. A separate test substitutes an observable fallback value to check which lanes the fast path handles. The prefix checks include empty bins, inclusive boundaries, a final threshold of 4,294,967,295, and rejected schemas. Concurrent Worker requests check the complete response against independently computed JSON.

## Local measurements

Absolute times are medians. Each percentage is the median of the candidate-to-ordered CPU ratios **within the same round**, minus one. The parentheses show how many rounds used less CPU than ordered. Differences between the absolute medians can give a different percentage. The host varied in speed during the trials, especially at 16 KiB.

The [resident benchmark](ordered-kernel.js) used Node.js 26.13.1 on CPU 2. Each call processes the same 16 KiB input and writes 65 result words. Six permutations balance the three kernels over 12 warm-up and 48 measured rounds, with 2,048 calls per case per round. The driver checks both result and input after each timed block. See the [raw samples](../results/group-batched-kernel.json).

| Input | Layout | Ordered ns/row | Batched ns/row | Prefix ns/row | Batched change | Prefix change |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| resident | declared | 53.21 | 47.54 | 42.79 | -11.6% (39/48) | -22.2% (42/48) |
| resident | mixed | 57.09 | 53.29 | 42.82 | -6.8% (38/48) | -26.7% (46/48) |

The [HTTP driver](../group_phases.py) used workerd 2026-12-16 on CPU 4 and a loopback client on CPU 7. [Trial one](../results/group-batched-http-one.json), [trial two](../results/group-batched-http-two.json), and [trial three](../results/group-batched-http-three.json) each started a fresh process per size, warmed each case with 48 requests, and rotated all six cases for 18 rounds. Each case ran 256, 96, or 32 requests per round, respectively. All 124,416 timed responses matched. CPU covers the main workerd thread per complete request.

| KiB | Layout | Ordered µs | Batched µs | Prefix µs | Batched change | Prefix change |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 16 | declared | 128.92 | 121.36 | 124.07 | -4.1% (31/54) | -0.9% (28/54) |
| 16 | mixed | 134.59 | 125.22 | 122.62 | -1.0% (28/54) | -6.0% (29/54) |
| 256 | declared | 602.88 | 539.82 | 498.70 | -10.1% (41/54) | -16.2% (46/54) |
| 256 | mixed | 605.68 | 620.62 | 545.76 | 4.4% (21/54) | -14.1% (41/54) |
| 1024 | declared | 1580.48 | 1564.91 | 1250.09 | 0.5% (26/54) | -16.8% (49/54) |
| 1024 | mixed | 1661.32 | 1809.30 | 1395.12 | 6.1% (18/54) | -18.0% (48/54) |

## Cloudflare Workers

One gated Worker served the same 256 KiB fixtures from DFW. The prebuilt Wasm matched the local module byte for byte. All 892 requests passed and matched invocation logs across [four clients](../results/group-batched-a4.json), [eight](../results/group-batched-b8.json), [eight](../results/group-batched-c8.json), and [four](../results/group-batched-d4.json). Each run used one initial request, six warm-ups, and six timed rounds per client across six cases. Each client rotated the six cases through all positions.

[Analytics](../results/group-batched-metrics.json) returned 385 samples. Each response size identifies one case within this experiment. All 13 samples with positive startup CPU belonged to declared-ordered, the initial route. Use the means with zero recorded startup CPU for comparisons. Means and percentiles account for sample intervals. The run count measures how often a candidate's zero-startup mean was lower than the control's within a run. Samples cannot be paired with individual requests.

| Case | Samples | Mean µs | Zero-start samples | Zero-start mean µs | Change | Runs lower | Zero-start p50 / p95 µs | All-sample memory p50 / p95 MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| declared-ordered | 75 | 1999.8 | 62 | 1527.0 | – | – | 1251 / 2567 | 2.087 / 2.758 |
| declared-batched | 62 | 1568.5 | 62 | 1568.5 | 2.7% | 1/4 | 1373 / 3026 | 2.063 / 2.798 |
| declared-prefix | 78 | 1425.9 | 78 | 1425.9 | -6.6% | 3/4 | 1308 / 2390 | 2.054 / 2.758 |
| mixed-ordered | 56 | 1693.5 | 56 | 1693.5 | – | – | 1519 / 2547 | 2.044 / 2.764 |
| mixed-batched | 55 | 1620.4 | 55 | 1620.4 | -4.3% | 3/4 | 1374 / 2747 | 1.856 / 2.767 |
| mixed-prefix | 59 | 1397.2 | 59 | 1397.2 | -17.5% | 4/4 | 1289 / 2228 | 2.058 / 2.722 |

All samples reported 65,536 bytes of Wasm memory. The routes share isolate state, so the memory percentiles cannot establish standalone savings. With declared rows, prefix improved mean CPU but had higher p50 CPU. On mixed rows, it reduced both p50 and p95 CPU. A repeat with different producers and threshold counts would help separate the effect of range shape from request variability.

Client timing includes upload, network, and response consumption. These are p50 / p95 milliseconds from 48 timed requests per case at four clients and 96 at eight. The CPU reduction did not consistently translate into lower client latency.

| Clients | Layout | Ordered | Batched | Prefix |
| ---: | --- | ---: | ---: | ---: |
| 4 | declared | 175.3 / 386.6 | 173.4 / 370.8 | 176.2 / 372.1 |
| 4 | mixed | 178.1 / 365.2 | 173.8 / 372.1 | 171.6 / 364.4 |
| 8 | declared | 193.9 / 412.7 | 189.1 / 406.3 | 201.3 / 388.2 |
| 8 | mixed | 200.4 / 391.5 | 197.1 / 388.7 | 192.2 / 406.7 |

## Reproduce

Use the [grouped Worker setup](../../examples/groups/README.md#run-the-example) on Linux, selecting available CPUs. The driver writes `build/group-batched-http.json` on each run. Keep separate copies for repeated trials.

```sh
npm run test:groups
taskset -c 2 node bench/groups/ordered-kernel.js --batched
ROUNDS=18 WORKERD_CPUS=4 taskset -c 7 npm run bench:groups:batched
node bench/groups/batched-report.js
node bench/staging/report.js --group-batched bench/results/group-batched-{a4,b8,c8,d4,metrics}.json
```

The two report commands use the checked-in data offline. Follow the [staging procedure](../staging/README.md#compare-batched-decoding-and-cumulative-bins) to collect new Cloudflare samples.
