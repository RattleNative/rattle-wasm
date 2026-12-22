# Akashi reports with shared SIMD array scans

The [hybrid Worker](../examples/reports/README.md#optional-hybrid-scanner) keeps Akashi's compiled field comparisons, short-container path, and 64 KiB page. It shares two numeric routines with the [Rason Mixed experiment](mixed.md). Both Workers use the same code for compact unsigned integers and runs of signed decimals. The hybrid build needs no Rason checkout, allocator, or second Wasm instance.

Choose the hybrid build when a report ignores large arrays with mixed values. In this run, it reduced median CPU by 78.5% against the existing Akashi scanner and 49.0% against Hono on that fixture. Flat and nested reports stayed within 1% of the original scanner. The original scanner retained a small advantage on space-separated and exponent-heavy arrays. It remains the default.

The [Cloudflare staging run](staging/hybrid.md) measured 62.4% lower mean CPU than Hono across five equally represented 1 MiB inputs. Client p95 varied with concurrency.

## HTTP CPU

Each cell gives median main-thread CPU in milliseconds per 1 MiB POST in local workerd. The [eight-round samples](results/hybrid-http.json) include wall time and peak RSS. Hybrid used less CPU than Hono in all eight rounds on each of these 13 inputs. The differences ranged from 6.6% for literals to 64.0% for flat reports, using ratios of medians.

| Input | Akashi | Hybrid | Rason Mixed | Hono |
| --- | ---: | ---: | ---: | ---: |
| Flat | 0.864 | 0.860 | 4.645 | 2.388 |
| Nested | 1.323 | 1.318 | 6.806 | 3.438 |
| 128 integers | 0.951 | 0.767 | 1.256 | 1.743 |
| 128 integers then false | 3.980 | 1.029 | 1.465 | 2.156 |
| 1,024 integers | 0.898 | 0.687 | 0.748 | 1.467 |
| Negative integers | 0.924 | 0.843 | 0.978 | 1.235 |
| Positive decimals | 0.974 | 0.831 | 1.008 | 1.791 |
| Negative decimals | 0.977 | 0.821 | 1.021 | 1.797 |
| Mixed values | 5.986 | 1.284 | 1.652 | 2.518 |
| Spaces | 1.029 | 1.050 | 5.119 | 1.275 |
| Exponents | 0.990 | 1.014 | 15.638 | 1.807 |
| Alternating | 2.288 | 1.117 | 3.250 | 1.252 |
| Literals | 3.035 | 0.990 | 3.945 | 1.060 |

Akashi and Hybrid both use the same generated latency schema. The original matches ASCII keys with packed comparisons and handles small ignored objects and arrays directly. For longer arrays the original [structural scanner](../examples/json/scan.rt) first locates a potential numeric leaf. Mixed values can force it to revisit a long prefix. Hybrid checks [numeric runs](../examples/json/runs.rt) and can resume at the first pending element. It uses the original leaf validator for whitespace and exponents. For short literals and single digits it can compare a token and its following comma together. This avoids repeatedly starting a vector scan on alternating numbers and booleans.

The [Node call samples](results/hybrid.json) isolate the host copy, Wasm invocation, and result read. On the 15,903-byte mixed input the original scanner took 95.41 µs and Hybrid took 15.41 µs. On the 16,268-byte space-separated input they took 10.38 and 11.49 µs. The extra probe can cost time when the original scanner already handles the whole array efficiently.

## Memory and module sizes

The table gives median workerd process high-water marks in MiB. Hybrid used slightly less peak RSS than Hono on 12 fixtures. For 1,024 integers it used 2.78 MiB more. VmHWM includes startup, runtime, and JIT memory. These small differences cannot establish a per-isolate saving.

| Input | Akashi | Hybrid | Rason Mixed | Hono |
| --- | ---: | ---: | ---: | ---: |
| Flat | 82.00 | 81.96 | 83.62 | 83.79 |
| Nested | 82.35 | 82.53 | 85.11 | 83.73 |
| 128 integers | 82.53 | 82.85 | 83.96 | 83.94 |
| 128 integers then false | 82.55 | 82.91 | 84.14 | 83.80 |
| 1,024 integers | 82.20 | 82.55 | 83.26 | 79.77 |
| Negative integers | 82.53 | 82.71 | 83.71 | 84.01 |
| Positive decimals | 82.41 | 82.86 | 83.77 | 84.21 |
| Negative decimals | 82.77 | 82.59 | 83.59 | 84.04 |
| Mixed values | 82.18 | 82.95 | 84.58 | 83.82 |
| Spaces | 82.62 | 82.84 | 83.58 | 83.96 |
| Exponents | 82.45 | 82.62 | 83.06 | 83.83 |
| Alternating | 82.32 | 82.72 | 83.67 | 83.80 |
| Literals | 82.33 | 82.83 | 83.15 | 83.88 |

The timed Workers expose only the latency report. The hybrid Wasm module grew to 31,904 bytes from 28,971. Both start with 65,536 bytes of linear memory and have zero imports. The Rason Mixed control starts with 131,072 bytes. The separate full reports build grew to 65,626 bytes from 63,523. Its Wasm file size and the size of its linear memory are independent. Both full builds share one page across all routes. The test suite checks concurrent requests against both bundles.

## Reproduction

For the binary hashes below, use [revision 1061338](https://github.com/RattleNative/rattle-wasm/tree/1061338). The [newer scan comparison](scan.md) rebuilds the original hybrid kernel alongside the revised whitespace scanner.

Follow the [published parser setup](parsers.md#reproduction). The three compiled modules use Akashi `5b0e011` and Rason `7341634` for the controls. The Hono 5.0.3 Worker uses [JSON.parse](events/stats.js) and materializes ignored arrays. All four share the stream reader, line limit, and result format. Every input has unique keys and valid UTF-8. The benchmark measures this reporting workload, including the cost of parsing unwanted values.

```sh
npm run build:hybrid
sha256sum -c bench/results/hybrid.sha256
taskset -c 6 node bench/blocks.js --hybrid
ROUNDS=8 WORKERD_CPUS=9 taskset -c 14 python3 bench/boundary.py --hybrid
npm run bundle:reports:hybrid
```

The [HTTP driver](boundary.py) reuses the [mixed fixtures](mixed.md#local-http) and adds 128 integers separated by a comma and space, 128 numbers with an exponent, 64 alternating pairs of 7 and true, and 42 repetitions of false, true, and null. Those four additional inputs use 1,024 rows padded to 1,024 bytes each. Each round rotates variant order and starts a fresh workerd process per variant. Each sample warms up with 48 POSTs and measures 32 more over a persistent loopback connection. The driver checks status and response bytes on every request and reads main-thread CPU from Linux schedstat. The [Node driver](blocks.js) uses six warmup and eighteen measured rounds.

The shared host used an AMD Ryzen AI Max+ 395, Node.js 26.13.1, workerd 2026-12-16, and V8 16.0.141.12. Other jobs ran during measurement. Treat differences of a few percent cautiously. The tables on this page cover local runs only.
