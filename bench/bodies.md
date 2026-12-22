# Bounded request bodies on workerd and Cloudflare

Keep streaming as the default. Consider [opt-in whole-body reads](../examples/fused/README.md#buffer-small-requests-with-an-enforced-upper-bound) for JSON Lines and text when an upstream producer already enforces a small byte limit. With 64 KiB inputs both routes used less mean CPU at both Cloudflare concurrency levels. RGBA was inconsistent, and larger uploads gained nothing reliable. These results compare readers on the same Wasm application.

## What changed

Both variants use Hono, one fused Wasm instance, and four-window BYOB reads. The stock example uses one window. The `buffered` variant can also read an entire request through `arrayBuffer()` when its independently supplied bound fits 65,536 bytes. It passes views of that buffer to the same synchronous kernels and preserves partial JSON lines. This avoids repeated stream operations but still copies each window into Wasm.

The [benchmark wrapper](staging/bodies.js) permits eight simultaneous buffered reads per instance so every eligible lane can use the selected reader. The default for the opt-in API is two. The measurement assumes trusted, generated fixtures. A public client cannot provide an enforceable bound through a header. For all inputs above 64 KiB both variants stream, which gives a control for run-to-run variation and the extra selection logic.

## Cloudflare Workers

On December 22, 2026, a single client machine ran four alternating rounds with four lanes, then four with eight lanes. Each variant received one initial request and nine warm-ups per run. All 904 DFW responses matched the expected status, body, and reader. Of 864 timed requests, 288 used whole-body reads and 576 streamed. All invocation logs matched. The two temporary Workers were removed after collection.

The 564 Workers Analytics samples include initial and warm-up requests. Each fixture has a unique response size, so the [report](staging/report.js) can group successful samples without request identifiers. The table shows weighted mean CPU in microseconds, with streaming first in each pair. Sample counts are unweighted. The last column excludes rows with nonzero startup CPU. Both deployments recorded nine starts, spread across different requests.

| Input | Samples | Mean CPU, µs | Change | Mean CPU with zero startup, µs |
| --- | ---: | ---: | ---: | ---: |
| JSON 16 KiB | 34 / 29 | 789.9 / 881.0 | +11.5% | 493.8 / 479.6 |
| Text 16 KiB | 26 / 20 | 516.8 / 511.6 | −1.0% | 516.8 / 511.6 |
| RGBA 16 KiB | 18 / 19 | 633.8 / 553.8 | −12.6% | 509.4 / 449.6 |
| JSON 64 KiB | 23 / 25 | 672.6 / 583.8 | −13.2% | 672.6 / 583.8 |
| Text 64 KiB | 24 / 24 | 528.9 / 484.7 | −8.4% | 528.9 / 484.7 |
| RGBA 64 KiB | 24 / 22 | 528.5 / 553.3 | +4.7% | 528.5 / 553.3 |
| JSON 1 MiB | 49 / 49 | 1,843.9 / 2,012.5 | +9.1% | 1,843.9 / 2,012.5 |
| Text 1 MiB | 46 / 45 | 1,239.1 / 1,251.7 | +1.0% | 1,164.5 / 1,251.7 |
| RGBA 1 MiB | 43 / 44 | 1,125.4 / 1,172.8 | +4.2% | 1,125.4 / 1,172.8 |

For 64 KiB JSON, mean CPU fell from 656 to 617 µs at four lanes and from 679 to 568 µs at eight. Text fell from 492 to 475 µs and from 549 to 487 µs. On the other hand, the 16 KiB JSON result changes direction when startup samples are excluded. Even the 1 MiB streaming controls differ by up to 9.1%. Treat this as one exploratory run. Separate isolate placement, small samples, and network variability limit the precision.

### Memory and latency

Both builds recorded 65,536 bytes of Wasm memory in every sample. Isolate memory at invocation end includes other active work and misses peaks. Weighted nearest ranks for both client runs combined fell from 3.009 to 2.681 MiB at p50 and from 5.818 to 4.775 MiB at p95. With four lanes the p95 rose slightly from 4.462 to 4.509 MiB. At eight lanes it fell from 6.380 to 5.397 MiB. There is no consistent per-request memory saving.

Client latency includes the upload and response over the network. Across the three routes, 144 timed requests per size and variant gave these nearest ranks in milliseconds.

| Input | Stream p50 / p95 | Hybrid p50 / p95 |
| --- | ---: | ---: |
| 16 KiB | 63.4 / 194.0 | 55.2 / 298.9 |
| 64 KiB | 114.5 / 269.4 | 110.0 / 264.9 |
| 1 MiB | 411.2 / 826.1 | 572.2 / 883.6 |

## Local workerd

The [driver](bodies.py) used one persistent loopback connection per fresh workerd process and reversed variant order each round. Each process received 48 warm-ups and then 512 requests at 16 KiB, 128 at 32–128 KiB, or 64 at larger sizes. All 61,440 timed responses passed the same checks. Workerd ran on CPU 4 and the driver on CPU 7.

The table gives the median of ten process means for main-thread CPU in microseconds per request. Wins count paired rounds with lower CPU for the hybrid reader. The last column shows median process peak RSS in MiB, including workerd and V8. A process high-water mark cannot be compared directly with Workers isolate samples.

| Input | Stream | Hybrid | Change | Wins | Peak RSS, stream / hybrid |
| --- | ---: | ---: | ---: | ---: | ---: |
| stats-16KiB | 67.01 | 61.98 | -7.5% | 7/10 | 83.67 / 84.67 |
| stats-32KiB | 80.61 | 75.79 | -6.0% | 8/10 | 80.41 / 79.96 |
| stats-64KiB | 110.37 | 103.64 | -6.1% | 8/10 | 84.87 / 84.60 |
| stats-128KiB | 173.76 | 167.07 | -3.9% | 6/10 | 90.09 / 90.01 |
| stats-256KiB | 275.26 | 260.96 | -5.2% | 5/10 | 87.20 / 86.83 |
| stats-1MiB | 815.69 | 848.89 | +4.1% | 4/10 | 86.79 / 86.75 |
| words-16KiB | 56.05 | 50.17 | -10.5% | 9/10 | 81.94 / 83.07 |
| rgba-16KiB | 53.87 | 49.16 | -8.7% | 10/10 | 81.95 / 83.07 |
| words-32KiB | 67.98 | 64.20 | -5.6% | 7/10 | 78.74 / 78.81 |
| rgba-32KiB | 64.51 | 59.33 | -8.0% | 8/10 | 78.85 / 78.77 |
| words-64KiB | 89.80 | 84.40 | -6.0% | 6/10 | 82.69 / 83.24 |
| rgba-64KiB | 84.72 | 85.20 | +0.6% | 4/10 | 82.85 / 83.16 |
| words-128KiB | 122.25 | 121.72 | -0.4% | 6/10 | 88.12 / 87.36 |
| rgba-128KiB | 116.96 | 115.76 | -1.0% | 6/10 | 88.72 / 87.74 |
| words-256KiB | 178.56 | 186.13 | +4.2% | 5/10 | 85.35 / 85.09 |
| rgba-256KiB | 174.57 | 174.75 | +0.1% | 6/10 | 85.42 / 85.46 |
| words-1MiB | 470.54 | 473.26 | +0.6% | 4/10 | 83.80 / 83.74 |
| rgba-1MiB | 472.74 | 489.00 | +3.4% | 4/10 | 83.89 / 83.96 |

## Reproduce

The benchmark code at `1b3f777` uses the same 33,936-byte module for both readers. Its SHA-256 is recorded in the [local results](results/bodies.json). A subsequent budget check also covers callbacks that synchronously start a nested request. The measured fixture callback only returns a size.

With the [fused build prerequisites](../examples/fused/README.md), run the local comparison on Linux, choosing two available CPUs. The driver writes `build/bodies.json`.

```sh
ROUNDS=10 WORKERD_CPUS=4 taskset -c 7 npm run bench:bodies
node bench/staging/report.js --bodies bench/results/bodies-stage-{four,eight,metrics}.json
```

The second command reads the sanitized [four-lane](results/bodies-stage-four.json), [eight-lane](results/bodies-stage-eight.json), and [Analytics](results/bodies-stage-metrics.json) files. See the [staging procedure](staging/README.md#compare-bounded-body-reads) for live trials.
