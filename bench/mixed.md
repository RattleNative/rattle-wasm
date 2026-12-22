# Two-page Rason and mixed numeric arrays

The [mixed Worker](../examples/rason/README.md#two-page-mixed-worker) reduces initial linear memory from 192 to 128 KiB. On 1 MiB local POSTs with ignored arrays, it used 19.5% less main-thread CPU than Hono for negative integers, 43.6% less for positive decimals, 43.0% less for negative decimals, and 34.7% less for mixed values. Hono took less CPU on flat and nested latency records. The specialized Akashi scanner remains the best choice for those ordinary reports.

## Local HTTP

Each cell gives median workerd main-thread CPU in milliseconds per 1 MiB POST over six rounds. [All samples](results/mixed-http.json) include wall time and peak RSS. Direct is the original Rason decoder. Batch is [the previous header cache and unsigned integer probe](rason.md). Small keeps that probe and changes the arena and escaped key allocation. Mixed adds signed decimal validation and resumes at the current element for other values. Akashi refers to its specialized scanner.

| Input | Direct | Batch | Small | Mixed | Akashi | Hono |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat | 5.339 | 4.883 | 4.884 | 4.837 | 0.874 | 2.451 |
| Nested | 7.703 | 7.238 | 7.181 | 7.123 | 1.486 | 3.506 |
| 128 integers | 10.326 | 1.264 | 1.265 | 1.259 | 0.946 | 1.737 |
| 128 integers then false | 10.606 | 10.846 | 10.754 | 1.556 | 4.161 | 2.234 |
| 1,024 integers | 10.025 | 0.813 | 0.815 | 0.804 | 0.959 | 1.542 |
| Negative integers | 5.539 | 5.522 | 5.534 | 1.038 | 0.973 | 1.289 |
| Positive decimals | 7.117 | 7.096 | 7.155 | 1.039 | 1.014 | 1.843 |
| Negative decimals | 7.050 | 7.035 | 7.069 | 1.051 | 1.009 | 1.842 |
| Mixed values | 7.527 | 7.976 | 7.567 | 1.761 | 6.123 | 2.698 |

The 128-integer case ending in a boolean used to force a complete reparse. Mixed kept the validated prefix, reducing CPU from 10.846 to 1.556 ms. With 1,024 unsigned integers, the ratio of original Direct to Mixed CPU was 12.47×. Batch already handled that input in 0.813 ms. Most of the speedup on unsigned arrays comes from the earlier integer probe.

The four new 128-element fixtures use 1,024 records padded to 1,024 bytes. Integers run from −1 to −128. The decimal fixtures use 0.5 through 127.5 and their negatives in separate runs. The mixed case replaces every sixteenth negative decimal with a boolean, null, a string containing delimiters, a nested array, an object, another boolean, an escaped Unicode string, or a number with an exponent. The Workers skip the array and still read all three report fields. Hono uses JSON.parse, which materializes the array. The fixtures use valid UTF-8 and unique keys.

## Memory

Median process high-water marks in MiB include the runtime, JIT, startup, and request processing. These samples show no consistent reduction in process RSS.

| Input | Direct | Batch | Small | Mixed | Akashi | Hono |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat | 83.18 | 82.85 | 83.02 | 83.38 | 82.08 | 84.01 |
| Nested | 84.61 | 84.46 | 84.14 | 84.83 | 82.23 | 84.15 |
| 128 integers | 83.02 | 83.26 | 83.21 | 83.39 | 82.84 | 83.96 |
| 128 integers then false | 83.05 | 82.87 | 82.83 | 84.46 | 82.47 | 84.04 |
| 1,024 integers | 83.01 | 82.84 | 82.82 | 83.10 | 82.60 | 79.59 |
| Negative integers | 83.16 | 83.03 | 82.90 | 83.32 | 82.42 | 84.01 |
| Positive decimals | 82.94 | 82.87 | 82.71 | 83.38 | 82.18 | 83.88 |
| Negative decimals | 83.13 | 82.79 | 82.78 | 83.67 | 82.40 | 84.08 |
| Mixed values | 83.03 | 83.12 | 83.63 | 84.92 | 82.35 | 83.78 |

The [module measurements](results/mixed.json) give 48,140 bytes for Batch, 48,295 for Small, and 50,051 for Mixed. The two-page builds retain the 48 KiB stack, 32 KiB host window, 32,456-byte line limit, and 64-container nesting limit. They reduce temporary allocation capacity from 96 to 32 KiB. The staged key decoder reserves the encoded key length to avoid excessive string growth. A different program that keeps multiple allocations live may still require the larger arena.

## Reproduction

Follow the [published parser setup](parsers.md#reproduction). Rebuild the SDK for the new arena flag. Use the same Git revisions for Akashi and Rason. Adjust CPU IDs to match the host.

```sh
npm run sdk
npm run test:rason
sha256sum -c bench/results/rason.sha256
sha256sum -c bench/results/mixed.sha256
taskset -c 6 node bench/blocks.js --mixed
ROUNDS=6 WORKERD_CPUS=9 taskset -c 14 python3 bench/boundary.py --mixed
npm run bundle:rason:mixed
```

The [HTTP driver](boundary.py) rotated six variants over six rounds. Each sample started a fresh local workerd process with 48 warmup requests and 32 measured POSTs over a persistent loopback connection. Every response had to match the expected status and bytes. CPU comes from Linux schedstat and peak RSS from VmHWM. The [Node driver](blocks.js) rotated six Wasm builds through six warmup and eighteen measured rounds. Those calls use unpadded array records and include the host copy and result read. They exclude HTTP.

This run used an AMD Ryzen AI Max+ 395, Node.js 26.13.1, Hono 5.0.3, workerd 2026-12-16, and V8 16.0.141.12. Other jobs ran on the host. Small differences may reflect scheduling. These local observations cannot establish deployed Cloudflare CPU time, billing, or per-isolate memory.
