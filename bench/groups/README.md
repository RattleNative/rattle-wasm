# Scaling grouped statistics

The [grouped Worker](../../examples/groups/README.md) computes count, sum, minimum, and maximum per range. With 16 overlapping ranges and a 256 KiB upload on Cloudflare, one Wasm pass used **81.2% less sampled mean CPU than 16 Wasm passes** and **55.3% less than one JavaScript pass**. Median client latency and p95 isolate memory were higher than JavaScript. No comparison with single-pass JavaScript reached 10×.

The [grouped output follow-up](output.md) interleaves group counts and measures how reusable totals and a Wasm JSON encoder affect allocation and isolate memory.

The [four-row SIMD and cumulative bin experiment](batched.md) compares two ways to reduce CPU time for 16 overlapping thresholds.

The [automatic threshold study](prefix.md) measures the current compile-time choice for 8–16 evenly spaced cumulative ranges. The scaling results below predate that optimization. To reproduce the original range updates, use the parent of `7a20dd7`.

The [isolated deployment study](isolated.md) compares startup, memory, GC, and CPU with separate Workers using the same cumulative algorithm.

The [producer format study](formats.md) includes producer encoding, HTTP upload, streaming decompression, and response time in a randomized comparison of JSONL, gzip, and compact records.

The [generated SDK comparison](sizes.md) measures the same four paths at 1, 16, 256, and 4,096 rows. The [large-batch study](large.md) compares separate Workers at 4,096 through 32,768 rows, including isolate memory and local peak RSS.

The [single-origin comparison](shared.md) randomizes grouped reports across shared sockets and measures upload timing, extra writes, and JS-to-Wasm calls.

The [generated SIMD study](generated.md) compares all six field orders with ordered matching, a handwritten scanner, and Hono JS.

The [JSON Lines comparison](lines.md) fuses framing and SIMD field checks with a per-row fallback to Akashi or Rason Direct. All four Workers receive identical JSONL bodies.

The [duration histogram study](histogram.md) measures compact window copies and compares two Wasm reducers with Hono JS on compact and JSONL inputs.

The [adaptive pool study](pool.md) measures the CPU and memory cost of retaining up to four or eight reusable buffers.

The [runtime study](runtime.md) compares a single reusable upload buffer and in-place final reads on Cloudflare and under forced local overlap.

The [compact record study](compact.md) measures two duration distributions, checked extensions, and two decoders for identical compact bytes.

The [wire format study](wire.md) compares producer CPU, upload time, Worker CPU, and isolate memory for the same rows in three formats.

The [upload timing study](upload.md) compares Fetch, fresh connections, pooled connections, and streamed request writes on those same builds.

## Controls

All three Workers use Hono, the same streaming adapter, four windows per BYOB read, and identical responses. The [generator](generate.js) declares 2, 4, 8, or 16 cumulative thresholds ending at 159 ms. The 16-group case has ranges 0–9, 0–19, and so on through 0–159. They intentionally overlap. Each resolution uses exactly the same [64-byte rows](fixtures.js), including rejected records and values above all thresholds.

- **hono** parses each row once with JSON.parse and updates all matching groups using JavaScript. The fixture has unique keys and canonical unsigned integers.
- **separate** copies a complete window once and calls a single-range Wasm reduction for each range on the same bytes. This includes one parser pass per range.
- **combined** copies each window once and uses one generated matcher and all the range checks in a single pass. Increasing the group count still increases comparisons, accumulator updates, and response size.

The combined benchmark module contains four generated reports in 48,371 bytes. The separate module uses 44,709 bytes. Staged gzip sizes were 14.09 KiB for JS, 23.92 KiB for separate, and 25.83 KiB for combined. The standalone four-range example used 23.09 KiB gzip without the gate.

## Cloudflare Workers

On December 22, 2026, the client sent the same 256 KiB upload to each version at four and then eight concurrent lanes. Six rounds per group count balanced the order of the three versions. All 894 DFW responses matched the expected status and exact body, and all invocation logs matched. Each row below includes 72 timed client requests. The [four-lane](../results/groups-stage-four.json) and [eight-lane](../results/groups-stage-eight.json) data also include 30 initial and warm-up requests in total.

The 601 [Analytics samples](../results/groups-stage-metrics.json) include initial and warm-up requests. The four response lengths identify the four workloads. CPU and isolate memory use sample interval weights. Counts are unweighted. The zero-start column retains only samples with zero recorded startup CPU. Client milliseconds include uploading the body and reading the response.

| Input | Variant | Samples | Mean CPU µs | Zero-start mean µs | CPU p50 / p95 µs | Isolate p50 / p95 MiB | Client p50 / p95 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2-groups-256KiB | hono | 47 | 2758.8 | 2319.2 | 1913 / 7481 | 3.373 / 3.870 | 252.5 / 407.1 |
| 2-groups-256KiB | separate | 56 | 1933.9 | 1562.4 | 1421 / 5936 | 2.438 / 6.138 | 181.4 / 391.2 |
| 2-groups-256KiB | combined | 60 | 1636.8 | 1179.0 | 1086 / 4450 | 2.315 / 2.931 | 270.0 / 444.3 |
| 4-groups-256KiB | hono | 50 | 2745.4 | 2745.4 | 1905 / 7974 | 3.496 / 3.870 | 332.3 / 410.4 |
| 4-groups-256KiB | separate | 45 | 2285.5 | 2285.5 | 2087 / 3415 | 3.053 / 6.880 | 168.4 / 378.9 |
| 4-groups-256KiB | combined | 49 | 1183.7 | 1183.7 | 1083 / 2123 | 3.422 / 4.780 | 341.6 / 396.8 |
| 8-groups-256KiB | hono | 44 | 2811.7 | 2811.7 | 2110 / 7158 | 3.620 / 5.993 | 330.6 / 406.6 |
| 8-groups-256KiB | separate | 45 | 3674.5 | 3674.5 | 3353 / 6214 | 3.797 / 6.505 | 181.0 / 396.5 |
| 8-groups-256KiB | combined | 43 | 1210.8 | 1210.8 | 1079 / 2067 | 4.659 / 6.013 | 351.3 / 417.9 |
| 16-groups-256KiB | hono | 50 | 2663.7 | 2663.7 | 2252 / 3717 | 5.744 / 5.994 | 302.4 / 379.5 |
| 16-groups-256KiB | separate | 59 | 6326.0 | 6326.0 | 5959 / 9328 | 4.786 / 8.365 | 191.4 / 397.1 |
| 16-groups-256KiB | combined | 53 | 1189.4 | 1189.4 | 1118 / 1912 | 5.402 / 8.120 | 347.6 / 408.5 |

All recorded starts occurred on the two-group input. The group counts ran in ascending order, so isolate age and memory reuse may affect the curve. Among samples with zero startup CPU, the combined mean ranged from 1,179 to 1,211 µs across all four resolutions. At 16 groups the combined mean was lower than JS at both four lanes (1,281 vs. 2,702 µs) and eight lanes (1,145 vs. 2,645 µs).

Across all inputs, isolate memory p50 / p95 was 3.496 / 5.992 MiB for JS, 3.920 / 7.496 MiB for separate, and 3.920 / 7.623 MiB for combined. Both Wasm variants retained a single 65,536-byte linear memory throughout. Isolate samples include concurrent work and may miss peaks. Client latency includes network variation. A CPU saving alone does not establish an end-to-end latency or memory saving. All three temporary Workers and private trial files were removed after verifying the deployment list.

## Local workerd

Workerd 2026-12-16 ran on CPU 4 and the HTTP driver on CPU 7. Each variant used a fresh process per round, a persistent loopback connection, and 48 warm-up requests. The driver rotated variant order over 12 rounds and checked all 50,688 timed responses. Each process served 256 measured requests for 16 KiB, 64 for 256 KiB, or 32 for 1 MiB.

Values are median main-thread CPU in microseconds per complete request. Ratios divide two medians. Peak RSS is the median process high-water mark in MiB, including V8 and workerd. See the [raw samples and module hashes](../results/groups-http.json).

| Input | JS | Separate | Combined | Separate / combined | JS / combined | RSS JS / separate / combined |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2-groups-16KiB | 90.22 | 70.78 | 63.12 | 1.12× | 1.43× | 77.26 / 79.80 / 79.62 |
| 4-groups-16KiB | 92.91 | 90.02 | 62.27 | 1.45× | 1.49× | 77.22 / 80.16 / 80.22 |
| 8-groups-16KiB | 101.30 | 141.25 | 71.22 | 1.98× | 1.42× | 77.41 / 79.79 / 79.49 |
| 16-groups-16KiB | 106.27 | 205.57 | 64.57 | 3.18× | 1.65× | 77.16 / 78.92 / 78.88 |
| 2-groups-256KiB | 706.02 | 455.76 | 313.06 | 1.46× | 2.26× | 78.48 / 86.34 / 85.80 |
| 4-groups-256KiB | 721.96 | 745.90 | 316.53 | 2.36× | 2.28× | 78.60 / 85.97 / 86.04 |
| 8-groups-256KiB | 861.48 | 1,399.25 | 348.46 | 4.02× | 2.47× | 80.73 / 84.09 / 83.84 |
| 16-groups-256KiB | 832.40 | 2,618.84 | 384.08 | 6.82× | 2.17× | 82.84 / 83.30 / 83.13 |
| 2-groups-1MiB | 2,595.76 | 1,640.82 | 1,073.67 | 1.53× | 2.42× | 87.95 / 83.19 / 83.33 |
| 4-groups-1MiB | 2,787.52 | 2,897.74 | 1,077.05 | 2.69× | 2.59× | 91.25 / 83.63 / 83.09 |
| 8-groups-1MiB | 2,806.70 | 5,249.98 | 1,139.52 | 4.61× | 2.46× | 90.92 / 82.96 / 82.95 |
| 16-groups-1MiB | 3,034.37 | 10,551.76 | 1,310.87 | 8.05× | 2.31× | 90.86 / 84.61 / 84.45 |

At 1 MiB, the combined CPU median rose 22.1% from 2 to 16 groups while the separate median grew 6.43×. The 8.05× ratio at 16 groups measures avoided repeated parsing. The single-pass JS comparison for the same fixture was 2.31×. These results cover shared filters and a single measurement field. Independent schemas, unrelated fields, and different match rates require separate measurements.

## Reproduce

Follow the [example setup](../../examples/groups/README.md#run-the-example). Choose two available Linux CPUs.

```sh
npm run test:groups
ROUNDS=12 WORKERD_CPUS=4 taskset -c 7 npm run bench:groups
node bench/staging/report.js --groups bench/results/groups-stage-{four,eight,metrics}.json
```

The driver writes `build/groups-http.json`. The final command reads the recorded samples offline. See the [staging procedure](../staging/README.md#compare-grouped-statistics) to run new trials.
