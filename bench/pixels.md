# Four RGBA pixels per Wasm load

On a 1 MiB upload of repeating colors, the new [RGBA summary](../examples/grayscale/src/lib.rt) used **41–45% less main-thread CPU than scalar Wasm** in local workerd. It also used **30–31% less than a Hono JavaScript implementation using the same packed arithmetic**. This is a CPU improvement. Peak process memory did not consistently improve across controls.

## Complete HTTP requests

Median main-thread CPU in microseconds per request over eight rounds. Every variant uses the same Hono routes, BYOB reader, 32,728-byte processing window, and JSON response. The first JavaScript control uses byte indexing. The [packed JS control](bytes/rgba.js) uses little-endian word loads, two integer multiplies, and a branch-free opacity count. The two Wasm builds differ only in the RGBA source.

| Input | Windows per read | Scalar Wasm | SIMD Wasm | JS | Packed JS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Repeating colors, 16 KiB | 1 | 56.7 | 51.3 | 86.5 | 71.8 |
| Repeating colors, 16 KiB | 4 | 56.6 | 54.1 | 65.0 | 73.8 |
| Repeating colors, 1 MiB | 1 | 882.0 | 518.6 | 933.4 | 742.8 |
| Repeating colors, 1 MiB | 4 | 824.7 | 454.8 | 858.5 | 663.9 |
| Mixed alpha, 1 MiB | 1 | 865.0 | 528.1 | 1,652.8 | 711.4 |
| Mixed alpha, 1 MiB | 4 | 797.4 | 451.0 | 1,608.5 | 688.6 |

The [staging fixture](staging/stats.js) repeats red, green, blue, and white pixels with one opaque pixel per group. Mixed alpha uses seeded random colors and independently chooses between transparent and opaque. The byte-indexed JS control slowed down considerably on this second distribution. Packed JS closed much of the gap. SIMD still used 26–35% less CPU than packed JS on mixed alpha. Across all 32 paired 1 MiB rounds it used less CPU than each control.

For repeating colors at four windows, median client time was 517 µs for SIMD, 897 µs for scalar Wasm, and 741 µs for packed JS. A 16 KiB request fits in a single window. Differences between read widths on that input include measurement noise.

## Where the time goes

Median Node.js microseconds per call over 14 measured rounds after seven warm-up rounds. Resident calls reuse bytes already in Wasm. Full calls include the shared [binding](../examples/bytes.js), a copy, and reading three results. The copy-only test repeats a typed array write and reads its endpoints. These independent measurements need not add up.

| Bytes | Copy only | Scalar resident | SIMD resident | Scalar full | SIMD full | JS | Packed JS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 16,384 | 0.104 | 5.304 | 1.226 | 5.526 | 1.329 | 5.073 | 3.666 |
| 32,728 | 0.333 | 10.759 | 2.527 | 11.056 | 2.821 | 10.547 | 7.396 |

At full capacity, SIMD processes **11.6 GB/s** including the copy, up from 2.96 GB/s. The resident loop reaches 12.95 GB/s. These are effective input rates on repeated, cache-hot buffers. They do not measure sustained DRAM bandwidth. The isolated copy took about 12% of a full SIMD call. Eliminating that copy alone offers little room for another large speedup. The [deployed comparison](staging/pixels.md) measures complete uploads with four and eight clients.

## Streaming and call costs

The [local workerd study](results/pixel-stages.json) measures a 1 MiB upload in twelve rotated rounds of fresh processes. All four [controls](pixel-stages.js) run the same Hono route, use the same SIMD module, and count complete pixels. Read drains the stream. Copy also writes each window to the shared page. Empty adds a zero-length summary call after every copy. Full runs the actual summary. The first three return zeros for opacity and luma. Each process receives 48 warm-ups and 64 timed requests with exact response checks.

Median main-thread CPU in µs per request follows. The last column shows median peak RSS for the full process in KiB. The number of BYOB reads comes from the [transferring reader test](../test/fused.test.js).

| Windows per read | Reads | Read | Copy | Empty | Full | Full peak RSS |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 33 | 441.14 | 448.18 | 454.39 | 491.38 | 85,078 |
| 2 | 17 | 393.90 | 406.51 | 405.70 | 450.52 | 84,506 |
| 4 | 9 | 356.53 | 375.56 | 382.14 | 420.91 | 85,920 |
| 8 | 5 | 355.18 | 375.91 | 378.98 | 418.09 | 94,662 |

At four windows, just routing, reading, counting pixels, and returning JSON took 85% of the full CPU median. Differences of a few microseconds between independent processes are noisy. At two windows the empty-call median even fell below copy alone. Moving from one to four windows saved 14.3% of full CPU. Doubling the buffer again saved only 0.7% and increased median peak process RSS by 8,742 KiB. Four is a reasonable option for large uploads with buffer space available. This experiment leaves the production default unchanged.

The [Node.js replay](pixel-calls.js) uses the same 32 full windows and 1,280-byte tail without Fetch. Across [25 measured rounds](results/pixel-calls.json), median main-thread CPU per upload was 0.24 µs for the control loop and 0.50 µs for 33 empty calls including binding and result handling. Copy alone took 11.68 µs, copy plus empty calls 11.70 µs, and the complete SIMD binding 85.80 µs. The empty calls use a cached zero length. This is a lower bound for the cost of handling actual windows. Reducing the number of asynchronous reads offers more leverage than combining the synchronous calls in this workload.

To reproduce, use the setup below and run `ROUNDS=12 WORKERD_CPUS=9 taskset -c 14 npm run bench:pixels:stages`. The published replay ran separately on CPU 9 with `taskset -c 9 node bench/pixel-calls.js`. An exploratory wall-clock run on CPU 14 showed substantial timing variation, so the replay records both thread CPU and elapsed time. Avoid other workloads on the selected CPUs.

## Implementation and memory

The [backend](../backend/memory.rt) keeps four unsigned words in a v128. Rattle allows a separate shift count for each lane. The backend uses one Wasm shift for uniform counts and falls back to four scalar shifts otherwise. Binaryen removes the fallback for the constant shift in this kernel.

The optimized loop loads 16 bytes once. In each word, multiplying the red and blue bytes by a packed coefficient puts both weighted contributions in the high half. Adding green and the rounding bias makes the top byte the exact integer luma. A byte equality mask selects the four alpha positions. The loop reduces at most 2²⁴ pixels at once to keep the sum within a u32. Scalar code handles up to three remaining complete pixels. The Worker rejects any incomplete final pixel.

The kernel reads an alignment-one array after checking the remaining length and reinterprets the vector bits on little-endian Wasm and x86. This avoids temporary slice descriptors and copies of the standard library's endian-check tuple. The [tests](../test/examples-profiles.test.js) check block totals across all RGB colors and place short inputs at the very end of linear memory.

Both fused modules use **one 64 KiB page**. The binary grew by 305 bytes, from 33,631 to 33,936. For the 1 MiB repeating fixture at four windows, median peak process RSS was 86,394 KiB for SIMD, 84,558 KiB for scalar Wasm, 86,118 KiB for JS, and 86,634 KiB for packed JS. Linux process peaks include the runtime. They cannot establish a Cloudflare isolate memory saving.

## Reproduce

Use the [fused build prerequisites](../examples/fused/README.md), a rebuilt SDK, Python 3.9 or newer, Linux procfs, and Git history containing `d8ddb0f`. Select CPUs available on the host.

```sh
bash tools/setup.sh
ROUNDS=8 WORKERD_CPUS=9 taskset -c 14 npm run bench:pixels
```

The [kernel driver](pixels.js) and [HTTP driver](pixels.py) write `build/pixels.json`. The [recorded samples](results/pixels.json) include hashes, request counts, timings, and memory peaks. The run used Rattle `5584ef6`, Akashi `5b0e011`, Node.js 26.13.1, and workerd 2026-12-16 on an AMD Ryzen AI Max+ 395. Each HTTP round rotates the order of four fresh processes. After 48 warm-ups per process, one client sends 512 small or 64 large requests over a persistent connection. It verifies every response byte. CPU comes from the main thread's Linux scheduler counters. These results cover local execution only.
