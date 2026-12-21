# Streaming and the JS-to-Wasm boundary

For a 16 KiB flat batch, copying the input took **65 ns** and the complete Wasm binding took **8,501 ns**. An empty aggregate with five result reads took about 23 ns. Eliminating the copy alone would leave most of the work intact.

The [stream reader](../../examples/events/stream.js) now uses a positive integer Content-Length below 32,456 bytes as a hint. It allocates one extra byte to distinguish a short final read from a full window. A 64-byte upload starts with 65 bytes of request-local storage instead of 32,457. A 16 KiB upload starts with 16,385 bytes. Unknown and large uploads keep the original 32,457-byte window.

If the smaller window fills, the reader copies it into the full window and continues. Both buffers exist briefly during this recovery. The declared size never determines EOF, truncation, or rejection. Actual line length still controls the 413 response. No request borrows Wasm scratch across an await.

## Synchronous calls in Node.js

The [driver](boundary.js) uses the same compiled seven-report module and the same flat and nested [staging rows](../staging/stats.js). Times are median nanoseconds per call across 20 measured rounds after four warm-ups. Each round rotates implementation order. The [samples](../results/boundary.json) include separate timings for the metadata export and prefix processing.

| Rows | Bytes | Copy | Empty aggregate | Resident input | Full binding | Prefix binding |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat | 64 | 10.66 | 22.62 | 68.03 | 75.35 | 85.26 |
| Flat | 1,024 | 15.21 | 22.66 | 558.92 | 575.24 | 590.76 |
| Flat | 16,384 | 65.23 | 22.79 | 8,434.76 | 8,500.92 | 8,534.15 |
| Nested | 64 | 10.64 | 21.95 | 81.54 | 91.23 | 106.95 |
| Nested | 1,024 | 14.69 | 21.66 | 1,097.11 | 1,118.89 | 1,121.03 |
| Nested | 16,384 | 64.79 | 21.98 | 16,908.07 | 16,983.89 | 17,161.98 |

The copy control writes the bytes into linear memory and checks the last byte. The resident control preloads input and its descriptor, calls the export, and reads five result words. The empty control runs that path with length zero. It still executes the empty-batch logic. The full binding includes the copy, slice length update, export, and result object. These are independent timings with different JIT and loop costs. Subtracting them cannot isolate a pure transition cost.

## Local workerd

The [HTTP driver](../boundary.py) starts a fresh process for each variant, request size, and round. The framing control reads the upload, finds the last LF in each window, and counts fixed 64-byte rows. The copy control adds a write to Wasm memory before framing. Both controls skip parsing. The two full variants compute the same four statistics with the same Wasm binary and binding. Only the Fetch adapter and reader differ. The [fixed reader](https://github.com/RattleNative/rattle-wasm/tree/a6b0ecb/examples/events) is pinned.

Times are median main-thread CPU microseconds per request. The last two columns show median peak process RSS in MiB, including warm-up. These are whole-process measurements.

| Input | Frame | Copy and frame | Fixed | Adaptive | Fixed MiB | Adaptive MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat 64 B | 42.44 | 41.79 | 47.44 | 44.84 | 84.93 | 78.32 |
| Flat 1,024 B | 43.46 | 43.33 | 49.00 | 46.75 | 85.15 | 78.38 |
| Flat 16,384 B | 50.63 | 50.56 | 62.09 | 62.74 | 84.99 | 82.71 |
| Flat 1,048,576 B | 449.84 | 463.08 | 1,046.96 | 1,042.69 | 81.63 | 81.48 |
| Nested 16,384 B | 52.58 | 54.23 | 71.49 | 73.46 | 85.09 | 82.96 |
| Nested 1,048,576 B | 462.27 | 501.21 | 1,646.85 | 1,656.74 | 81.55 | 81.62 |

The adaptive reader reduced local CPU time by 5.5% at 64 bytes and 4.6% at 1 KiB. Peak RSS fell by about 6.6 MiB in both runs. The 16 KiB results showed lower peak RSS and slightly higher CPU. At 1 MiB, both versions use the full window. Differences under 1% at that size are small relative to run-to-run variability. Some copy controls finished faster than framing alone, illustrating the noise floor. The measurements include HTTP, routing, stream reads, and response construction.

The [raw process measurements](../results/boundary-http.json) contain eight rounds with rotating launch order. Each process served 48 warm-up requests and either 512 timed requests up to 16 KiB or 32 timed requests at 1 MiB. The client checked the status and exact expected body of each response. The controls return only the correct record count and neutral statistics. CPU uses Linux schedstat and peak RSS uses VmHWM.

## Local reproduction

Use the [reports setup](../../examples/reports/README.md#run-locally) and a checkout containing the fixed-reader commit. These runs used Node.js 26.13.1 and workerd 2026-12-16 on a shared AMD Ryzen AI Max+ 395. The HTTP benchmark requires Linux procfs and Python 3.

```sh
taskset -c 6 npm run bench:boundary
ROUNDS=8 WORKERD_CPUS=6 taskset -c 10 npm run bench:transport
```
