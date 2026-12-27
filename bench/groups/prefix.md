# Automatic cumulative bins for grouped statistics

On the 256 KiB Cloudflare fixture, **automatic bins reduced sampled mean CPU by 4.2% at eight groups and 12.9% at sixteen** relative to direct Wasm updates, excluding samples with recorded startup CPU. The JavaScript implementation used the same one-bin algorithm and consumed 3.06× and 2.34× as much CPU, respectively. These ratios describe one workload. The study did not demonstrate a 10× gain, consistent latency savings, or lower standalone memory usage.

## Compiler decision

The [schema macro](../../examples/events/schema.rt) selects the update strategy at compile time. With 8–16 ranges, the lower bound of every range must be zero and each inclusive upper bound plus one must equal the one-based range index times the first width. All arithmetic for recognizing the shape uses u64 so the exclusive limit can be 2³². The [example](../../examples/groups/README.md#automatic-cumulative-thresholds) works with either field matcher.

For a matching measurement below the exclusive limit, integer division selects the first group that should receive the value. The reducer updates only that bin. After processing a window, the prefix scan adds each preceding cumulative count and sum to the current bin. The preceding minimum wins if the preceding group is nonempty. The current maximum wins if the current bin is nonempty. This uses the existing result buffer. Each subsequent window starts with fresh bins and the Worker merges the cumulative results as before.

Smaller or irregular reports keep the unrolled comparisons. No sorting or rewriting of the user's ranges takes place. [Tests](../../test/groups.test.js) read the selected widths in a test module and check range order and every result word against a JavaScript reference. Cases include seven and eight groups, a unit width, the maximum u32 value, duplicates, overlaps, gaps, and descending upper bounds.

## How the distribution affects CPU

The [resident benchmark](prefix-kernel.js) compares ordered row matching with direct updates against one-bin updates. It forces the [experimental implementation](prefix.rt) at two and four groups to study the cost below the threshold. At eight and sixteen groups, it measures the actual generated automatic implementation. The control uses the internal `@direct` marker to keep the original comparison sequence. The same predicate rejects cached rows and non-2xx responses in both arms.

Each 16 KiB window contains 256 padded records. All upper limits end at 159 ms. Spread cycles through 0–192 ms using a stride of 73. Low cycles through 0–9 ms and every qualifying row contributes to every group. High cycles through 150–159 ms and only the last group matches. Outside cycles through 160–192 ms. All records count toward the denominator.

[Raw samples](../results/group-prefix-kernel.json) use Node.js 26.13.1 on CPU 2. Each case alternates order over eight warm-ups and 32 measured rounds of 512 calls per arm. Thread CPU includes the Wasm call and result write. The driver checks the input and all output words after each block.

Absolute times are medians. Local changes use the median of within-round candidate-to-direct ratios, minus one. The count shows rounds with lower CPU than direct. A ratio of medians may differ, particularly on this busy host.

| Distribution | Groups | Direct ns/row | Bins ns/row | Change | Rounds lower |
| --- | ---: | ---: | ---: | ---: | ---: |
| spread | 2 | 55.45 | 54.42 | 0.8% | 15/32 |
| low | 2 | 57.22 | 53.16 | -6.3% | 23/32 |
| high | 2 | 53.66 | 54.37 | 0.6% | 14/32 |
| outside | 2 | 51.99 | 51.80 | -0.5% | 19/32 |
| spread | 4 | 58.46 | 57.04 | -1.6% | 22/32 |
| low | 4 | 61.09 | 52.85 | -13.1% | 30/32 |
| high | 4 | 53.20 | 53.20 | 0.1% | 15/32 |
| outside | 4 | 52.80 | 53.69 | 1.6% | 12/32 |
| spread | 8 | 62.69 | 56.75 | -10.8% | 26/32 |
| low | 8 | 68.26 | 52.75 | -22.7% | 31/32 |
| high | 8 | 53.20 | 53.18 | 0.0% | 13/32 |
| outside | 8 | 52.70 | 50.70 | 0.0% | 16/32 |
| spread | 16 | 72.18 | 55.48 | -23.0% | 32/32 |
| low | 16 | 87.03 | 53.11 | -38.1% | 32/32 |
| high | 16 | 53.77 | 53.09 | -1.9% | 18/32 |
| outside | 16 | 52.89 | 50.13 | -5.8% | 25/32 |

At four groups the change for spread was small, and the high and outside cases were slightly slower. Eight was the first tested size with a double-digit reduction for spread. Low benefited most because direct updates repeat work for every threshold. High and outside avoid most of that work already. Eight is a conservative heuristic from these four sizes. The exact crossover may differ for other inputs and processors.

## Full requests in local workerd

The [probe](prefix-probe.js) runs all six cases on one origin. The [fixtures](prefix-inputs.js) give every case the same spread upload with unique keys and canonical unsigned integers. Each route uses Hono and shares a single spare upload buffer. Response lengths of 1,024–1,029 bytes identify the cases using trailing JSON whitespace. The driver verifies every response against independent totals.

- **Direct** uses ordered Wasm matching and checks all eight or sixteen ranges per measurement.
- **Auto** uses the same matcher and automatically selected bins. Both Wasm routes use typed totals and the Wasm JSON encoder.
- **Hono JS** uses [JSON.parse with the same binning algorithm](hono.js), JavaScript totals, and JavaScript serialization. This comparison includes parsing, copying, merging, and formatting. It cannot isolate framework overhead. The fixture avoids differences in duplicate-key and numeric-token semantics.

The [HTTP driver](../group_phases.py) ran workerd 2026-12-16 on CPU 4 with a persistent client on CPU 7. [Trial one](../results/group-prefix-http-one.json), [trial two](../results/group-prefix-http-two.json), and [trial three](../results/group-prefix-http-three.json) each started a fresh process per size. Each case received 48 warm-ups and six balanced rounds, with 256, 96, or 32 requests per round for increasing sizes. All 41,472 timed responses passed. The table shows main-thread CPU per request. The last column gives the median within-round ratio of JS CPU to auto CPU.

| KiB | Groups | Direct µs | Auto µs | Hono JS µs | Auto change | Rounds lower | JS / Auto |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 | 8 | 111.14 | 109.70 | 181.65 | 2.2% | 7/18 | 1.43× |
| 16 | 16 | 115.96 | 110.98 | 165.35 | -11.9% | 12/18 | 1.47× |
| 256 | 8 | 488.08 | 493.12 | 1106.21 | -5.5% | 13/18 | 2.31× |
| 256 | 16 | 575.91 | 529.67 | 1186.26 | -11.1% | 17/18 | 2.36× |
| 1024 | 8 | 1199.82 | 1136.22 | 2758.07 | -9.1% | 15/18 | 2.47× |
| 1024 | 16 | 1313.97 | 1162.63 | 2991.77 | -12.7% | 17/18 | 2.52× |

## Cloudflare Workers

The gated deployment ran a 55,291-byte Wasm module in a 28.18 KiB compressed Worker bundle. The prebuilt module matched the local binary. All 892 requests succeeded in DFW and matched invocation logs across runs with [four](../results/group-prefix-a4.json), [eight](../results/group-prefix-b8.json), [eight](../results/group-prefix-c8.json), and [four clients](../results/group-prefix-d4.json). Each run included one initial request, six warm-ups, and six timed rounds of all six cases at the selected concurrency. The upload was 256 KiB per request. The deployment used the code in `bedbe22`. A subsequent JS setup check rejects fractional bin widths. Both tested widths were integers.

The [456 Analytics samples](../results/group-prefix-metrics.json) are independent observations identified by response length. They cannot be joined to individual requests. All 13 samples with positive startup CPU were for the initial direct-8 route. The CPU comparison below uses samples with zero recorded startup CPU to avoid charging all startup work to this one case. Means and percentiles account for sample intervals.

| Case | Samples | Mean µs | Zero-start samples | Zero-start mean µs | Zero-start p50 / p95 µs | All-sample memory p50 / p95 MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| direct-8 | 83 | 1752.4 | 70 | 1343.2 | 1283 / 2091 | 2.466 / 3.879 |
| auto-8 | 69 | 1286.4 | 69 | 1286.4 | 1263 / 1934 | 2.481 / 4.016 |
| hono-8 | 90 | 3937.6 | 90 | 3937.6 | 2864 / 12185 | 2.468 / 4.019 |
| direct-16 | 69 | 1400.3 | 69 | 1400.3 | 1297 / 2155 | 2.491 / 4.014 |
| auto-16 | 60 | 1219.0 | 60 | 1219.0 | 1099 / 2056 | 2.742 / 4.018 |
| hono-16 | 85 | 2856.4 | 85 | 2856.4 | 2386 / 5950 | 2.491 / 4.025 |

For each group count, the table compares the pooled means and counts how often auto had the lower mean in the four individual runs.

| Groups | Auto vs. direct | Runs below direct | JS / Auto | Runs below JS |
| ---: | ---: | ---: | ---: | ---: |
| 8 | -4.2% | 4/4 | 3.06× | 4/4 |
| 16 | -12.9% | 4/4 | 2.34× | 4/4 |

The eight-group JS mean was sensitive to slow samples. The p95 was 12,185 µs while the median was 2,864 µs. Sample counts differ by case, and the difference between the two JS means does not establish that adding groups reduced CPU. The eight-group improvement over direct Wasm was modest. Small local HTTP requests sometimes cost more with bins.

All samples reported 65,536 bytes of Wasm memory. Every route shared the instance and an upload buffer pool with one idle slot, including JS requests. The isolate readings cannot establish how much memory a standalone JS deployment would use. See the [independent deployment study](isolated.md) for a memory comparison.

Client p50 / p95 in milliseconds includes upload and response consumption. Each case contributed 48 timed requests at four clients and 96 at eight. At eight clients the eight-group auto median was higher than direct, while the sixteen-group median was lower.

| Clients | Groups | Direct | Auto | Hono JS |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 8 | 171.5 / 375.5 | 175.6 / 518.6 | 182.8 / 390.3 |
| 4 | 16 | 181.0 / 378.0 | 174.0 / 370.8 | 175.1 / 376.1 |
| 8 | 8 | 247.0 / 442.2 | 268.4 / 425.1 | 259.4 / 420.8 |
| 8 | 16 | 258.8 / 409.6 | 229.5 / 415.6 | 249.9 / 405.5 |

## Reproduce

Use the [grouped example setup](../../examples/groups/README.md#run-the-example) on Linux with Node.js thread CPU timing. Select available CPUs. The benchmark drivers write `build/group-prefix/kernel.json` and `build/group-prefix-http.json`. Save the HTTP file separately after each trial.

```sh
npm run test:groups
taskset -c 2 npm run bench:groups:prefix:kernel
ROUNDS=6 WORKERD_CPUS=4 taskset -c 7 npm run bench:groups:prefix
node bench/groups/prefix-report.js
node bench/staging/report.js --group-prefix bench/results/group-prefix-{a4,b8,c8,d4,metrics}.json
```

The last two commands use the recorded samples offline. See the [private staging steps](../staging/README.md#compare-automatic-cumulative-thresholds) for a new Cloudflare trial.
