# What helps Rason Direct on Workers?

The [two-page follow-up](mixed.md) extends the scanner to signed decimals and mixed arrays and rechecks memory use.

For a 1 MiB report with 1,024 ignored integers per row, the original Direct Worker used **12.48–12.55 times** the main-thread CPU of the [batch Worker](../examples/rason/README.md#batch-experiments). The ratio fell below 2 for eight integers per row. Keep the specialized Akashi scanner for ordinary latency reports. The batch Worker is worth considering for feeds with large, compact integer arrays that the application can skip.

## Isolating the changes

Each cell gives median main-thread CPU in milliseconds per 1 MiB POST in [local workerd](results/rason-http.json). The first four columns use Rason. Cache reuses validated member prefixes within each Wasm call. SIMD validates skipped arrays of nonnegative decimal integers without converting them to numbers. The combined build appears under “Both.”

| Input | Direct | Cache | SIMD | Both | Akashi generic | Akashi specialized |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat | 5.181 | 4.587 | 5.233 | 4.635 | 3.027 | 0.838 |
| Nested | 7.299 | 7.418 | 6.591 | 6.696 | 3.661 | 1.290 |
| 128 integers | 10.349 | 10.072 | 1.310 | 1.230 | 1.337 | 0.928 |
| 128 integers followed by false | 10.257 | 10.163 | 10.440 | 10.232 | 4.130 | 3.984 |

Header reuse alone saved 11.5% CPU on flat records and cost 1.6% on the nested mix with changing layouts. SIMD alone reduced the integer fixture to 12.7% of Direct CPU. With both changes, the ratio of Direct to batch CPU was 8.41. A final boolean forced a full rescan and erased the gain.

The [Node calls](results/rason.json) include copying input into Wasm, aggregating, and reading the result. The unpadded 16,344-byte integer fixture took 163.83 µs with Direct, 164.02 µs with cache, 14.91 µs with SIMD, and 12.78 µs with both. That 12.82× ratio excludes HTTP. Arrays of decimal fractions took 140.05 µs with Direct and 138.54 µs with both. Escaped text showed little change.

## Array length and position

[The second HTTP run](results/arrays-http.json) moved the ignored field from the first to the last position. Each array contains consecutive integers starting at zero. The report still reads three fields per row. Holding the body at 1 MiB changes the record count as the array grows. Compare variants within a row.

| Integers | Records | Position | Direct ms | Batch ms | Direct / batch | Akashi specialized ms |
| ---: | ---: | --- | ---: | ---: | ---: | ---: |
| 8 | 8,192 | First | 5.667 | 3.033 | 1.87× | 1.022 |
| 8 | 8,192 | Last | 5.618 | 2.858 | 1.97× | 1.042 |
| 128 | 2,048 | First | 9.958 | 1.258 | 7.92× | 0.975 |
| 128 | 2,048 | Last | 9.980 | 1.223 | 8.16× | 0.963 |
| 1,024 | 256 | First | 9.524 | 0.759 | 12.55× | 0.904 |
| 1,024 | 256 | Last | 9.421 | 0.755 | 12.48× | 0.929 |

The combined module grows by 791 bytes to 48,140 bytes. Every Rason build starts with 192 KiB of linear memory. Both Akashi controls start with 64 KiB. With 1,024 integers first, process peak RSS was 82.64 MiB for Direct, 82.71 MiB for batch, and 82.33 MiB for specialized Akashi. These data show no material memory saving over Direct.

## Hono comparison

In [a separate rotation](results/arrays-hono-http.json), all three Workers used the same stream reader, line limit, and response format. [Hono 5.0.3](events/hono-stats.js) decodes each window and calls [JSON.parse per row](events/stats.js), which materializes the ignored array. Each Wasm Worker scans bytes directly. These fixtures use valid UTF-8, unique keys, and canonical integers. This comparison measures whole implementations on those inputs. It cannot attribute the difference to routing alone.

| Input | Akashi specialized ms | Batch ms | Hono ms | Batch peak MiB | Hono peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: |
| Flat | 0.852 | 4.674 | 2.371 | 83.34 | 83.96 |
| Nested | 1.328 | 6.998 | 3.420 | 84.72 | 84.04 |
| 128 integers then false | 4.102 | 10.565 | 2.196 | 82.31 | 83.73 |
| 8 first | 1.140 | 3.648 | 2.329 | 83.26 | 83.96 |
| 8 last | 1.214 | 3.016 | 2.207 | 83.04 | 84.14 |
| 128 first | 1.048 | 1.391 | 2.072 | 82.83 | 83.72 |
| 128 last | 0.981 | 1.250 | 1.748 | 83.40 | 84.12 |
| 1,024 first | 0.933 | 0.796 | 1.492 | 82.87 | 79.72 |
| 1,024 last | 1.039 | 0.845 | 1.847 | 82.83 | 79.66 |

Batch used 29–33% less CPU than Hono for 128 integers and 47–54% less for 1,024. At 1,024, peak process RSS was about 3.2 MiB higher than Hono. Hono took less CPU than either Wasm Worker when the last array element was a boolean.

## Reproduction and limits

Use the [published parser revisions and SDK](parsers.md#reproduction). The build keeps the 64-container depth limit and stages the optional code in a temporary copy of Rason. From the repository root, set `AKASHI` and `RASON` and run the following.

```sh
npm run test:rason
sha256sum -c bench/results/rason.sha256
taskset -c 9 node bench/blocks.js --rason
ROUNDS=6 WORKERD_CPUS=9 taskset -c 14 python3 bench/boundary.py --rason
ROUNDS=6 WORKERD_CPUS=6 taskset -c 10 python3 bench/boundary.py --arrays
ROUNDS=6 WORKERD_CPUS=9 taskset -c 14 python3 bench/boundary.py --arrays-hono
```

The [Node driver](blocks.js) rotated six modules for six warmup and eighteen measured rounds. The [HTTP driver](boundary.py) rotated variants over six rounds per fixture. Each sample started a fresh workerd process, warmed it with 48 POSTs, and measured 32 POSTs over one loopback connection. It checked every response byte. Tables show medians of sample means and ratios of medians. The raw files include wall time, peak RSS, and all CPU samples.

These are local results from an AMD Ryzen AI Max+ 395, Node.js 26.13.1 and workerd 2026-12-16 with V8 16.0.141.12. Other jobs ran on the machine. Compare within each rotation. Main-thread CPU comes from Linux schedstat and excludes other threads. VmHWM includes the whole process. Neither metric predicts deployed Cloudflare CPU time or per-isolate memory.
