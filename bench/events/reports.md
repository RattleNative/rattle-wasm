# Generated report matchers

See the [six-rule comparison with JavaScript](reductions.md) for the current Worker. This earlier experiment used the [three-rule Worker at fdbf26b](https://github.com/RattleNative/rattle-wasm/tree/fdbf26b/examples/reports). At 50% selectivity, the generated kernels ran **4.60× as fast for cache misses** and **5.03× as fast for server errors** as the general scanner. The original event case ran close to the hand-written implementation. These measurements cover local synchronous calls, including the input copy and result reads. They exclude HTTP, stream reads, and routing.

## Comparing the two three-rule modules

Both variants use identical Rattle declarations, inputs, JS bindings, and build settings. The generic control always calls the full JSON scanner. The generated variant first checks the flat record shape and can reject a record early. The table shows median microseconds per batch and the ratio of generic to generated time.

| Input | Generic µs | Generated µs | Speedup |
| --- | ---: | ---: | ---: |
| Events, short rows | 88.82 | 12.62 | 7.04× |
| Events, no matches | 57.53 | 4.04 | 14.23× |
| Events, half match | 61.21 | 10.40 | 5.89× |
| Events, all match | 69.11 | 17.60 | 3.93× |
| Events, invalid rows | 64.24 | 20.00 | 3.21× |
| Events, nested readings | 42.39 | 24.96 | 1.70× |
| Events, 16 KiB staging input | 64.83 | 12.24 | 5.30× |
| Cache misses, 0% matched | 57.54 | 6.67 | 8.63× |
| Cache misses, 50% matched | 56.94 | 12.39 | 4.60× |
| Cache misses, 100% matched | 63.72 | 17.97 | 3.55× |
| Server errors, 0% matched | 63.26 | 7.06 | 8.96× |
| Server errors, 50% matched | 63.08 | 12.53 | 5.03× |
| Server errors, 100% matched | 73.77 | 18.34 | 4.02× |

The two new workloads each contain 256 records with the predicate first. All-matching batches require full validation. The smaller improvement on nested readings reflects the cost of restarting qualifying rows in the general scanner. The specialized three-rule module is 35,805 bytes versus 27,638 bytes for the generic control. Both use a single 64 KiB page.

## Cost of replacing the hand-written matcher

The single-rule build isolates the original `/events` workload. Its generated module is 24,889 bytes versus 25,219 bytes for the hand-written module from [5f6f10e](https://github.com/RattleNative/rattle-wasm/tree/5f6f10e). On the 16 KiB staging input, generated code took 11.45 µs versus 11.21 µs for the hand-written code, about 2.2% slower. On the other six inputs the generated single-rule build ranged from 1.3% faster to 8.7% slower. The main benefit over the hand-written implementation is reusing the validator across declarations.

The [earlier Cloudflare experiment](schema.md) ran the hand-written version. This trial used local Node.js for timing and local workerd for route and concurrency checks.

## Reproduce

Check out [fdbf26b](https://github.com/RattleNative/rattle-wasm/tree/fdbf26b) to run this version. Use the [report setup](../../examples/reports/README.md#run-locally) and a Git checkout that includes the baseline commit. The [driver](reports.js) checks results before timing and verifies a checksum during timing. It rotates the execution order for each round. After four warm-up rounds, each implementation gets twenty samples of 256 calls each. The [raw samples](../results/reports-bench.json) include batch sizes, expected outputs, module sizes, and nanoseconds per call. The command below ran on a shared AMD Ryzen AI Max+ 395 with Node.js 26.13.1. CPU affinity limits scheduling but does not eliminate contention.

```sh
taskset -c 6 npm run bench:reports
```
