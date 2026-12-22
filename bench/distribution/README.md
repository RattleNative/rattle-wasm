# Computing distributions in one scan

Use the [one-pass Worker](../../examples/distribution/README.md) when a large JSON Lines upload needs both statistics and latency buckets. At 1 MiB, one pass saved 24.2% of sampled mean CPU against two Wasm passes on Cloudflare and 44.7% locally. The Cloudflare RGBA result was mixed. The two-pass implementation already beat JavaScript on large images, and combining the two passes had little measurable effect there.

This experiment uses explicit reductions written in Rattle. The compiler specializes the selected build. It does not automatically combine arbitrary loops or separately compiled modules.

## How the comparison works

All three versions run the same [Hono routes and streaming adapter](../../examples/distribution/http.js) with four-window BYOB reads. A single HTTP request returns a summary and four bucket counts. Timings cover the full response.

- **hono** runs a [single JavaScript pass](hono.js) with JSON.parse or packed RGBA arithmetic. The JSON fixtures use canonical unsigned integers and unique keys. The JavaScript control does not model every malformed input or duplicate-key rule.
- **separate** writes each window to Wasm once, computes a histogram, then calls the original summary export on the same input.
- **combined** writes the same bytes once and accumulates all fields during one scan. Both Wasm versions use Rattle, the same specialized JSON matcher, the same SIMD luma computation, and a single 64 KiB page. The [tests](../../test/distribution.test.js) check copied byte counts, exact responses, overflow, truncated pixels, and interleaved requests.

The combined Wasm module is 27,839 bytes, down from 34,573 for separate exports. The gated staging bundles were 14.29 KiB gzip for JS, 24.12 KiB for separate, and 23.64 KiB for combined. The deployable one-pass example without the gate was 23.36 KiB gzip.

## Cloudflare Workers

On December 22, 2026, the driver ran six rounds per input with four concurrent clients and then eight. Each variant occupied each position equally. The driver paused for 500 ms before large bursts. The first attempt stopped at a 404 during warm-up, before timing began. A fresh run against the same deployments verified 894 DFW responses, including 864 timed requests. All invocation logs matched. The temporary Workers were removed and the original Worker list was verified.

The 621 [Analytics samples](../results/distribution-stage-metrics.json) include initial and warm-up calls. Unique response sizes identify the workloads. CPU and memory use sample interval weights. Sample counts are unweighted. The zero-start column only includes samples with zero recorded startup CPU. Filtering changes the population and cannot eliminate placement differences. Client latency covers the full upload and response, using the 72 timed requests in each row from the [four-client](../results/distribution-stage-four.json) and [eight-client](../results/distribution-stage-eight.json) runs.

| Input | Variant | Samples | Mean CPU µs | Zero-start mean µs | CPU p50 / p95 µs | Isolate p50 / p95 MiB | Client p50 / p95 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| latency-16KiB | hono | 40 | 863.1 | 666.1 | 592 / 2484 | 2.514 / 4.028 | 66.7 / 310.3 |
| latency-16KiB | separate | 35 | 843.0 | 595.1 | 534 / 3476 | 1.763 / 2.122 | 65.7 / 208.1 |
| latency-16KiB | combined | 35 | 1017.8 | 715.1 | 708 / 3331 | 1.638 / 1.980 | 56.6 / 214.9 |
| rgba-16KiB | hono | 40 | 672.5 | 672.5 | 488 / 1633 | 2.484 / 3.797 | 54.1 / 140.5 |
| rgba-16KiB | separate | 23 | 468.8 | 468.8 | 462 / 659 | 2.090 / 2.481 | 57.4 / 169.3 |
| rgba-16KiB | combined | 29 | 559.8 | 529.4 | 466 / 1004 | 1.996 / 2.452 | 48.8 / 170.9 |
| latency-1MiB | hono | 72 | 7541.7 | 7081.4 | 6984 / 13781 | 3.374 / 3.870 | 476.7 / 1035.7 |
| latency-1MiB | separate | 72 | 4855.8 | 4108.8 | 3866 / 12214 | 2.135 / 3.441 | 626.3 / 1076.2 |
| latency-1MiB | combined | 71 | 3680.1 | 3279.4 | 2903 / 7608 | 2.011 / 3.632 | 485.2 / 1029.5 |
| rgba-1MiB | hono | 73 | 5807.1 | 5547.0 | 3285 / 14193 | 3.746 / 4.244 | 506.8 / 1011.3 |
| rgba-1MiB | separate | 69 | 1689.7 | 1523.7 | 1421 / 3135 | 2.195 / 4.312 | 477.6 / 970.5 |
| rgba-1MiB | combined | 62 | 1715.3 | 1597.5 | 1346 / 4239 | 2.385 / 3.194 | 546.1 / 991.2 |

For large JSON, mean CPU dropped from 5,901 to 4,257 µs with four clients and from 4,323 to 3,392 µs with eight. Excluding startup samples also preserved the direction. On 16 KiB JSON, one pass cost 20.7% more than two passes and 17.9% more than JS in this trial.

For large RGBA, the combined implementation used 70.5% less mean CPU than JS. Relative to two Wasm passes, it used 5.8% less CPU at four clients and 6.2% more at eight. Its overall mean was 1.5% higher. The CPU advantage over JS cannot be attributed solely to fusion. Median client latency for both large inputs was higher than JS despite lower CPU.

Across all sampled inputs, isolate memory p50 / p95 in MiB was 3.296 / 4.106 for JS, 1.965 / 3.429 for separate, and 1.948 / 3.010 for combined. Both Wasm builds recorded 65,536 bytes of linear memory throughout. Isolate samples include concurrent work at invocation end and can miss peaks. The sample mix differs between versions. This single trial does not establish a general memory or latency advantage.

## Local workerd

Median main-thread CPU in microseconds per complete request. The savings column compares the two Wasm medians. Wins count paired rounds in which the combined kernel used less CPU than the separate kernels.

| Input | Hono JS | Two passes | One pass | CPU saved | Wins | JS / one pass |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JSON 16 KiB | 79.77 | 66.45 | 54.17 | 18.5% | 12/12 | 1.47× |
| RGBA 16 KiB | 85.31 | 53.83 | 52.77 | 2.0% | 7/12 | 1.62× |
| JSON 1 MiB | 2,410.14 | 1,516.94 | 838.48 | 44.7% | 12/12 | 2.87× |
| Nested JSON 1 MiB | 3,143.72 | 2,532.82 | 1,337.07 | 47.2% | 12/12 | 2.35× |
| RGBA 1 MiB | 804.32 | 511.72 | 469.17 | 8.3% | 11/12 | 1.71× |
| Mixed RGBA 1 MiB | 815.01 | 496.35 | 460.61 | 7.2% | 12/12 | 1.77× |

The [standard fixtures](fixtures.js) use repeated 64-byte JSON rows and four repeating colors. The [second run](../distribution.py) shuffles keys, adds nested metadata, varies the predicates and duration, and tests random colors with mixed alpha. Both variants of each input use independent expected totals. JSON and RGBA have different amounts of work to share. Computing another JSON report separately repeats parsing and validation. The SIMD pixel summary already needs little CPU compared with reading the body.

Median peak process RSS in MiB for 1 MiB inputs follows. These numbers include the whole workerd process. The difference between the two Wasm builds stays below 0.4 MiB in all four cases.

| Input | Hono JS | Two passes | One pass |
| --- | ---: | ---: | ---: |
| JSON | 92.08 | 86.13 | 86.07 |
| Nested JSON | 92.63 | 86.82 | 86.85 |
| RGBA | 82.73 | 84.39 | 84.42 |
| Mixed RGBA | 83.32 | 84.76 | 84.43 |

Workerd 2026-12-16 and the driver ran on separate CPUs. Each variant used a fresh process per round with 48 warm-ups and a persistent loopback connection. The driver rotated the three variants across 12 rounds and checked all 46,080 timed responses, using 512 requests per small case and 64 per large case in each process. See the [standard](../results/distribution.json) and [varied](../results/distribution-varied.json) samples.

## Reproduce

Use the [example prerequisites](../../examples/distribution/README.md#run-locally). Choose available Linux CPU numbers.

```sh
npm run test:distribution
ROUNDS=12 WORKERD_CPUS=4 taskset -c 7 npm run bench:distribution
ROUNDS=12 WORKERD_CPUS=4 taskset -c 7 npm run bench:distribution -- --varied
node bench/staging/report.js --distribution bench/results/distribution-stage-{four,eight,metrics}.json
```

The last command runs offline. See the [staging procedure](../staging/README.md#compare-distribution-kernels) for a live comparison.
