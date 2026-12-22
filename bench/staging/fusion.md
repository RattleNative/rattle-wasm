# One Wasm instance versus three on Cloudflare Workers

The [fused Worker](../../examples/fused/README.md) reduced linear memory **from 192 KiB to 64 KiB** while preserving all three streaming routes. Observed p95 isolate memory fell 4.3%. Request CPU moved in opposite directions at four and eight concurrent uploads. Keep fusion optional for applications that benefit from a smaller fixed allocation.

## Deployment and memory

Two temporary Workers served 1,180 verified requests through DFW on December 22, 2026 (US Central time). Both used the same Hono routes, BYOB reader, Rattle kernels, and response formats. The [split control](runtime-wasm.js) loads one module per route. The [fused version](../../examples/fused/http.js) compiles the same sources together in one crate. It reserves a separate JSON descriptor so a report cannot corrupt the byte kernels' cached slice length.

| Metric | Split | Fused |
| --- | ---: | ---: |
| Wasm instances per Worker module evaluation | 3 | 1 |
| Linear memory in every Analytics sample | 192 KiB | 64 KiB |
| Combined Wasm file size | 34,118 B | 34,244 B |
| Gzipped staging upload | 25.70 KiB | 25.64 KiB |
| Isolate memory p50 / p95 | 2.808 / 4.060 MiB | 2.637 / 3.887 MiB |
| Analytics samples | 398 | 399 |
| Observed isolate starts | 9 | 10 |
| Startup CPU p50 | 6.513 ms | 6.502 ms |

[Workers Analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) measures shared isolate memory at invocation end. The 128 KiB reduction in linear memory applies to the loaded kernels. It does not predict the entire isolate footprint. For example, median memory on 1 MiB text rose from 3.152 to 3.263 MiB while JSON fell from 2.591 to 2.356 MiB. Startup CPU uses nonzero samples only. There were too few starts to establish a cold-start advantage. The deployment CLI separately reported 6 ms for split and 7 ms for fused.

## CPU and latency

Each cell shows mean invocation CPU in milliseconds from [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/). Only timed 1 MiB requests are included. Each input had 32 calls per deployment at four clients and 64 at eight. The 16 KiB controls often measured zero at whole-millisecond resolution.

| Input | Split, 4 | Fused, 4 | Split, 8 | Fused, 8 | Split pooled | Fused pooled |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| JSON Lines | 2.031 | 1.719 | 1.828 | 2.188 | 1.896 | 2.031 |
| Word count | 1.250 | 1.125 | 1.109 | 1.219 | 1.156 | 1.188 |
| RGBA summary | 1.875 | 1.719 | 1.750 | 1.938 | 1.792 | 1.865 |
| Equal workload mix | 1.719 | 1.521 | 1.563 | 1.781 | 1.615 | 1.694 |

The fused Worker used 11.5% less mean CPU at four clients and 14.0% more at eight. Pooling by request gives twice the weight to eight clients and yields a 4.9% increase. Giving both concurrency levels equal weight yields 1.641 and 1.651 ms, a 0.6% increase. The direction reversal across all three routes and the single run per concurrency level limit what we can attribute to fusion.

| Clients | Implementation | Mean Worker wall time | Client p50 / p95 |
| ---: | --- | ---: | ---: |
| 4 | Split | 8.302 ms | 596 / 756 ms |
| 4 | Fused | 7.167 ms | 385 / 736 ms |
| 8 | Split | 7.156 ms | 431 / 797 ms |
| 8 | Fused | 8.250 ms | 678 / 960 ms |

The client measured from the start of Fetch through the last response byte. Network and upload time contributed to the end-to-end measurements. None of these timed large requests carried the first-request marker.

## Local initialization and calls

The [Node.js benchmark](../fusion.js) starts from precompiled modules. Instance creation includes reading each memory's byte length. A three-call sequence runs the report, words, and RGBA in order. This includes host copies, descriptor updates, calls, and reading the results. The sizes are per kernel. The [raw measurements](../results/fusion-calls.json) contain 20 rounds after six warm-ups, alternating which implementation goes first.

| Operation | Split | Fused |
| --- | ---: | ---: |
| Instantiate the complete set | 18.54 µs | 9.08 µs |
| Three calls, empty | 82 ns | 110 ns |
| Three calls, 64 B each | 128 ns | 157 ns |
| Three calls, 16 KiB each | 13.54 µs | 13.35 µs |

The split application already dispatches each route directly from JavaScript. No request needs a Wasm-to-Wasm call between modules. Fusion reduces instance creation work while retaining one host call per block. The fused report also restores its slice descriptor on each call. These measurements include all of those effects and cannot isolate a pure transition cost.

The host used Node.js 26.13.1 and an AMD Ryzen AI Max+ 395. The driver forces garbage collection before each instantiation batch, outside the timed region. Local startup excludes compilation, route registration, and Cloudflare isolate initialization.

## Reproduction

Use the [fused Worker setup](../../examples/fused/README.md). The [hashes](../results/fusion.sha256) cover all four binaries. The control modules matched the [previous streaming trial](runtime.md) byte for byte.

```sh
taskset -c 1 npm run bench:fusion
sha256sum -c bench/results/fusion.sha256
node bench/staging/report.js --fusion bench/results/fusion-stage-{four,eight,metrics}.json
```

One macOS client with Node.js 24.18.0 ran eight alternating rounds per fixture. The [four-client](../results/fusion-stage-four.json) and [eight-client](../results/fusion-stage-eight.json) files include 1,152 timed requests plus 28 initial and warm-up calls. All requests matched expected status and response bytes and joined to successful invocation logs. The [797 Analytics samples](../results/fusion-stage-metrics.json) cover all phases and use sample-interval weights for nearest-rank memory percentiles. The collector groups successful samples by unique response lengths for the per-input breakdown. Both staging deployments were removed. Follow the [paired deployment instructions](README.md#split-and-fused-wasm-comparison) to repeat the trial.
