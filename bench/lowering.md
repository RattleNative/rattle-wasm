# Address checks and multi-value returns

The [memory backend](../backend/memory.rt) now returns the five words of a latency report and the six words of a streaming result directly between Wasm functions. In local workerd, this change and the pointer optimization together reduced median main-thread CPU time by 14–19% on 1 MiB reports. The 64 B and 1 KiB requests still favored Hono JS. None of the tested modules needed fewer initial memory pages.

## Generated code

The [baseline](baseline.sh) builds the [previous backend](https://github.com/RattleNative/rattle-wasm/tree/f569cd3/backend) with the same Rattle frontend and tools as the [new backend](https://github.com/RattleNative/rattle-wasm/tree/040ac3b/backend). The router and reports builds check byte-for-byte MIR equality before timing. Both use the same Binaryen options. The three independent Workers use their regular unoptimized builds and share the same input MIR across backends.

* Rattle uses 64-bit pointers. A checked address converted back from wasm32 already fits in 32 bits. The backend tracks that upper bound through straight-line assignments and accounts for added field offsets and indexes. Calls and control-flow boundaries discard these facts. Wasm continues to check the access against linear memory.
* Eligible records up to six aligned words can stay in locals across calls. Larger records use memory. Public exports still take addresses. The wrapper captures the results before writing, then stores the highest lane first using a Wasm immediate offset. This checks the end of the range without a wrapping 32-bit addition. The [regression tests](../test/core.test.js) cover overlapping buffers, out-of-range addresses, and partially valid output ranges with and without Binaryen.

| Module | Wasm bytes before → after | Calls to `$addr` before Binaryen | Initial memory for both |
| --- | ---: | ---: | ---: |
| Pagination | 336 → 336 | 0 → 0 | None |
| Word count | 830 → 811 | 12 → 11 | 64 KiB |
| Grayscale | 667 → 658 | 12 → 6 | 128 KiB |
| Router | 4,078 → 3,954 | 144 → 125 | 64 KiB |
| Reports | 66,323 → 63,179 | 1,111 → 850 | 64 KiB |

In the optimized reports binary, direct call sites fell from 265 to 192 and `memory.copy` sites fell from 31 to 15. Load sites increased from 797 to 913 and store sites from 687 to 882. These counts describe the entire module. They do not measure how many times an instruction ran or how many bytes it transferred. The binary shrank by 4.7%.

## Local HTTP

The [HTTP driver](boundary.py) sent the same [JSON Lines fixtures](staging/stats.js) to `POST /http/latency` over a persistent loopback connection. Both Wasm variants used the [reports Worker](../examples/reports/worker.js) with identical bundled JavaScript. The [Hono 5.0.3 control](events/hono-stats.js) uses the same stream reader and computes the same summary with [JSON.parse](events/stats.js). It registers only the measured route. The inputs contain valid UTF-8, unique keys, and canonical integer tokens. The implementations can differ on other inputs.

Each cell is the median of nine rounds with rotating order. Each round starts a fresh workerd process for each variant and input, warms it with 48 requests, then measures 512 requests for sizes through 16 KiB or 32 requests for 1 MiB. The client checks every status and response body. CPU is main-thread time per request in microseconds from Linux schedstat. RSS is peak process memory in MiB, including warm-up. The [raw samples](results/lowering-http.json) also include elapsed time.

| Input | Previous CPU | New CPU | Hono CPU | Hono CPU / new CPU | Previous RSS | New RSS | Hono RSS |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat 64 B | 45.37 | 44.57 | 41.78 | 0.94× | 78.09 | 78.35 | 72.91 |
| Flat 1 KiB | 47.05 | 45.12 | 43.87 | 0.97× | 78.71 | 78.75 | 72.61 |
| Flat 16 KiB | 60.37 | 57.17 | 79.07 | 1.38× | 82.89 | 82.96 | 76.81 |
| Flat 1 MiB | 1,043.49 | 896.02 | 2,336.10 | 2.61× | 81.53 | 81.41 | 84.27 |
| Nested 16 KiB | 68.91 | 64.01 | 93.94 | 1.47× | 83.11 | 83.09 | 76.80 |
| Nested 1 MiB | 1,628.27 | 1,322.72 | 3,330.32 | 2.52× | 81.70 | 81.57 | 84.16 |

At 1 MiB, the new Worker used about 2.6–2.9 MiB less peak RSS than Hono. At smaller sizes Hono used about 5–6 MiB less. Between Wasm versions, median RSS changed by less than 0.3 MiB across all sizes. The measurements include workerd and V8 overhead. They cannot establish per-isolate memory use, billed CPU, or latency on Cloudflare.

## Synchronous calls

The [Node.js driver](backend.js) checks results, warms the implementations, alternates order across 12 pairs of batches, and compares checksums. The table shows the median of the three process medians in nanoseconds per call. See [run 1](results/lowering-1.json), [run 2](results/lowering-2.json), and [run 3](results/lowering-3.json) for all samples and paths. Report calls include the JS binding, input copy, and result conversion. The prefix result also includes the consumed byte count.

| Case | Previous | New | Previous / new |
| --- | ---: | ---: | ---: |
| Flat 64 B aggregate | 88 | 70 | 1.25× |
| Flat 1 KiB aggregate | 579 | 465 | 1.24× |
| Flat 16 KiB aggregate | 8,403 | 6,684 | 1.26× |
| Flat 16 KiB prefix | 8,542 | 6,765 | 1.26× |
| Nested 16 KiB aggregate | 17,093 | 13,145 | 1.30× |
| Nested 16 KiB prefix | 17,198 | 13,176 | 1.31× |
| Pagination | 19 | 19 | 1.00× |
| Indexed router, 256 routes | 111 | 110 | 1.01× |
| Word count, 16 KiB | 22,959 | 20,084 | 1.14× |
| Grayscale, 16 KiB, copied output | 6,346 | 7,011 | 0.91× |
| Grayscale, 16 KiB, borrowed output | 4,312 | 4,313 | 1.00× |

Pagination produced identical binaries. Routing changed little. The grayscale measurement with `bytes.slice()` regressed in all three runs, with ratios from 0.80× to 0.94×. Reading the borrowed view synchronously before the next call was flat. This leaves the cause of the copied-output slowdown open. The [grayscale Worker](../examples/grayscale/worker.js) still copies the response to keep it independent of later writes.

## Reproduction

Use the [reports setup](../examples/reports/README.md#run-locally), a bootstrapped Rattle tree, and Git history containing `f569cd3`. Leave `RATTLE_WASM_SDK` unset to rebuild the local backend. These runs used Node.js 26.13.1 and workerd 2026-12-16 on a shared AMD Ryzen AI Max+ 395. The HTTP driver requires Python 3 and Linux procfs. Adjust the CPU numbers for your machine.

```sh
taskset -c 6 npm run bench:lowering
cp build/lowering.json build/lowering-1.json
for i in 2 3; do
    taskset -c 6 node bench/backend.js --lowering
    cp build/lowering.json "build/lowering-$i.json"
done
ROUNDS=9 WORKERD_CPUS=6 taskset -c 10 npm run bench:lowering:http
```

The HTTP samples are in `build/lowering-http.json`. Both commands run locally.
