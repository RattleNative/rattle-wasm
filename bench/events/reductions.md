# Compound filters and streaming reductions

The [six-rule reports Worker at 76d31ce](https://github.com/RattleNative/rattle-wasm/tree/76d31ce/examples/reports) used one Wasm instance. See the [one-pass comparison](stats.md) for the seventh report. At 50% selectivity, the three new kernels took **6.60 to 7.56 µs per 256 records**. JavaScript took 5.02× to 6.36× as long for the same batches. These local measurements include the input copy and result reads for Wasm and UTF-8 decoding for JavaScript. They exclude HTTP, stream handling, Hono routing, and cold starts.

## Median time per batch

The [driver](reports.js) feeds the same bytes to all three implementations. The general scanner runs the same Rattle rules with specialization disabled. The optimized module can reject an ineligible row early. Each new fixture uses flat JSON objects with the predicates first. For two predicates, half the rejected rows fail the first condition and half fail the second.

| Reduction | Matched | General µs | JSON.parse µs | Specialized µs | General / specialized | JS / specialized |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Uncached 5xx count | 0% | 34.61 | 43.30 | 4.99 | 6.94× | 8.69× |
| Uncached 5xx count | 50% | 36.11 | 42.62 | 6.92 | 5.22× | 6.16× |
| Uncached 5xx count | 100% | 36.33 | 41.64 | 8.87 | 4.10× | 4.70× |
| Minimum 2xx duration | 0% | 33.03 | 41.59 | 3.95 | 8.36× | 10.52× |
| Minimum 2xx duration | 50% | 34.84 | 42.00 | 6.60 | 5.28× | 6.36× |
| Minimum 2xx duration | 100% | 39.57 | 42.27 | 9.20 | 4.30× | 4.59× |
| Maximum uncached 2xx duration | 0% | 34.50 | 39.46 | 4.77 | 7.23× | 8.27× |
| Maximum uncached 2xx duration | 50% | 38.08 | 37.95 | 7.56 | 5.04× | 5.02× |
| Maximum uncached 2xx duration | 100% | 43.74 | 35.52 | 9.13 | 4.79× | 3.89× |

The 10.52× result requires every row to fail the status check. With every row eligible, the new kernels ran 3.89× to 4.70× as fast as JavaScript. The JavaScript control assumes valid JSON, unique keys, and canonical unsigned numbers for these fixtures. It can use the parsed values directly. The Wasm matcher also validates the rest of each contributing row and preserves the first occurrence of each field.

The [raw samples](../results/reductions-bench.json) also cover the original event and sum workloads. On the 16 KiB staging batch the six-rule build took 6.70 µs, the single-rule build took 6.35 µs, and the original hand-written matcher took 6.14 µs. On nested events the six-rule build ran 1.71× as fast as the general scanner. The fallback has to rescan qualifying rows.

## Size and memory

The specialized Wasm module is 52,374 bytes. The generic six-rule module is 36,712 bytes. The [previous three-rule build](reports.md) was 35,805 bytes. Wrangler reported 11.55 KiB compressed for the complete six-rule Worker in a dry run. The single-rule module grew from 24,889 to 24,971 bytes.

All six routes share one 64 KiB linear memory. Each concurrent upload has its own 32,457-byte JS window. Those figures exclude compiled machine code, runtime buffers, and JS heap overhead. This trial did not measure peak isolate memory or deployed Workers CPU time.

## Reproduce

Check out [76d31ce](https://github.com/RattleNative/rattle-wasm/tree/76d31ce) for this experiment. Use the [report setup](../../examples/reports/README.md#run-locally) and a checkout including the historical hand-written matcher. The run used Node.js 26.13.1 on a shared AMD Ryzen AI Max+ 395. CPU affinity reduces migration but other processes can still affect the measurements.

```sh
taskset -c 6 npm run bench:reports
```

The driver asserts the complete output before timing, checks a running total during timing, and rotates implementation order every round. Each median covers 20 rounds of 256 calls after four warm-up rounds. The output in `build/reports-bench.json` records nanoseconds per call, input sizes, expected outputs, and module sizes.
