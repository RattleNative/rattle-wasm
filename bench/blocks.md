# SIMD batches and response copies

At 16 KiB the [word counter](../examples/words/src/lib.rt) ran **13.15× faster** than the previous Wasm kernel in Node.js. For the full POST request in local workerd, the new version used **15.7% less main-thread CPU** than the old one. The grayscale Worker benefited most on large images. The report scanner had little effect on HTTP CPU.

The [build script](blocks.sh) compiles the [previous sources](https://github.com/RattleNative/rattle-wasm/tree/9d1508f/examples) and current sources with the same SDK. Both implementations use the same input limits, response formats, and initial memory sizes. [The previous backend measurements](lowering.md) use the scalar word counter on both sides to isolate compiler changes.

## Word counting

Each SIMD comparison produces a bit mask with one bit per byte. XOR of the masks for bytes at least 9 and at least 14 selects the five ASCII controls from tab through carriage return. Combining this with the space mask identifies separators. Shifting the separator mask one bit left and inserting the previous block's last bit identifies possible word starts. Clearing current separators leaves the actual starts. The memory backend lowers `u64.count_ones()` to `i64.popcnt` for both word starts and line feeds.

The loop uses 64-byte blocks, then 16-byte blocks, followed by at most 15 scalar bytes. The [tests](../test/examples-profiles.test.js) move separators, high bytes, and nonseparators through block boundaries. The input size can end in the middle of a word.

The [Node.js driver](blocks.js) times the binding, input copy, Wasm call, and conversion of the three result words. Each cell is the median nanoseconds per call over 16 measured rounds after four warm-ups. Order rotates every round. All variants must match an independent result and each batch checksum. See the [raw samples](results/blocks.json).

| Bytes | Scalar | Scalar + Binaryen | SIMD | SIMD + Binaryen | Previous / new |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 52.69 | 54.41 | 54.69 | 54.73 | 0.96× |
| 64 | 127.21 | 135.26 | 68.27 | 42.22 | 3.01× |
| 127 | 204.09 | 215.55 | 158.58 | 68.60 | 2.98× |
| 1,024 | 1,308.70 | 1,372.73 | 493.81 | 138.63 | 9.44× |
| 16,384 | 19,992.93 | 21,093.89 | 6,729.32 | 1,520.16 | 13.15× |
| 32,728 | 40,062.86 | 42,317.01 | 13,186.99 | 3,133.94 | 12.78× |

At 16 KiB, SIMD alone gave 2.97×. Enabling Binaryen on the SIMD build gave another 4.43×. Binaryen alone slowed the scalar build on this input. The example build now enables both. The module grew from 811 to 1,459 bytes and still uses one 64 KiB page. Inputs below 16 bytes use only the scalar tail.

## Grayscale and reports

The previous [grayscale Worker](../examples/grayscale/worker.js) used `bytes.slice()` before constructing a response. The [Fetch body extraction algorithm](https://fetch.spec.whatwg.org/#concept-bodyinit-extract) already copies a typed array's bytes. Passing the exact view directly removes one allocation and a copy of up to 65,496 bytes per response. The [workerd test](../test/grayscale-snapshot.js) creates a second response using the same instance before returning the first. Both HTTP variants use the same Wasm binary. This change avoids the slow copied-output path observed in the [earlier test](lowering.md#synchronous-calls). The cause of the variation in standalone `slice()` timings remains unknown.

The [JSON Lines scanner](../examples/json/batch.rt) now extracts up to 64 delimiters from a block. A 32-byte remainder occupies the high half of the same mask. Both widths measure positions back from the end of the block. This preserves empty rows and unfinished final lines without reading past the slice.

The reports binary grew from 63,179 to 63,523 bytes. Synchronous scans of 1,200 short records improved from 4,005 to 3,787 ns. Flat 16 KiB inputs improved from 6,721 to 6,556 ns. Nested 16 KiB inputs slowed from 13,236 to 13,375 ns. The raw results include unpadded versions of both fixtures. Across full HTTP requests, all four report comparisons with the previous version were within 1%.

## Local HTTP

The [driver](blocks.py) rotates three versions across nine rounds, starting a fresh workerd process per input and version each round. A persistent loopback connection carries 48 warm-ups followed by 512 measured requests, or 32 for 1 MiB. Every status and response byte is checked. The Hono 5.0.3 [word](bytes/words.js) and [grayscale](bytes/grayscale.js) controls share the Wasm Workers' request reader. The [report control](events/hono-stats.js) shares the streaming reader, registers the measured route, and parses valid canonical JSON rows with `JSON.parse`.

CPU columns show median main-thread microseconds per request from Linux schedstat. RSS columns show median peak process memory in MiB including warm-up. The [raw HTTP results](results/blocks-http.json) also contain wall times. The Hono ratio compares CPU time with the new Worker. A ratio above one favors Wasm.

| Input | Old CPU | New CPU | Hono CPU | Hono / new | Old RSS | New RSS | Hono RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Words 64 B | 44.81 | 42.23 | 46.69 | 1.11× | 77.29 | 74.21 | 79.27 |
| Words 16 KiB | 77.59 | 65.44 | 80.15 | 1.22× | 85.00 | 85.59 | 85.89 |
| Words 32,728 B | 111.23 | 83.70 | 110.40 | 1.32× | 90.19 | 90.52 | 91.37 |
| RGBA 64 B | 42.85 | 43.45 | 44.89 | 1.03× | 76.27 | 76.44 | 75.52 |
| RGBA 16 KiB | 75.33 | 73.22 | 78.40 | 1.07× | 89.46 | 87.31 | 88.29 |
| RGBA 65,496 B | 189.33 | 173.27 | 186.94 | 1.08× | 118.13 | 119.73 | 121.07 |
| Flat 16 KiB | 61.30 | 60.95 | 79.65 | 1.31× | 82.86 | 82.68 | 77.03 |
| Flat 1 MiB | 943.55 | 936.75 | 2,374.75 | 2.54× | 81.68 | 81.55 | 84.57 |
| Nested 16 KiB | 71.51 | 71.52 | 98.74 | 1.38× | 82.67 | 83.05 | 76.71 |
| Nested 1 MiB | 1,371.25 | 1,380.06 | 3,398.11 | 2.46× | 81.71 | 81.54 | 84.13 |

Removing a temporary buffer did not consistently reduce peak RSS. At the largest RGBA size CPU fell 8.5% from the previous version while peak RSS rose 1.60 MiB. Small timing differences can vary with scheduling and garbage collection. These measurements include runtime overhead and cannot establish per-isolate memory, billed CPU, or production latency on Cloudflare.

## Reproduction

Use the [reports setup](../examples/reports/README.md#run-locally) and a checkout with Git history containing `9d1508f`. These measurements used Node.js 26.13.1 and workerd 2026-12-16 on a shared AMD Ryzen AI Max+ 395. The HTTP test requires Python 3 and Linux procfs. Adjust CPU numbers for your host.

```sh
taskset -c 6 npm run bench:blocks
ROUNDS=9 WORKERD_CPUS=6 taskset -c 10 npm run bench:blocks:http
```

Outputs are `build/blocks.json` and `build/blocks-http.json`. Neither command deploys a Worker.
