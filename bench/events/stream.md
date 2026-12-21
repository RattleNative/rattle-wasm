# Streaming JSON Lines on local workerd

These measurements predate event specialization. See the [specialized matcher results](schema.md) for the current Worker.

The [event Worker](../../examples/events/README.md) processed 32 MiB at **397.5 MiB/s** versus **356.8 MiB/s** for Hono with the same streaming reader. Wasm used 10.0% less main-thread CPU time. Both streaming implementations kept peak process RSS near 78 MiB. Buffering the entire request in Hono raised that peak to 171.9 MiB. Streaming accounts for most of the memory savings here.

## Throughput

MiB/s over a single loopback connection. Each rate uses the median of eight round-average request times. The last column compares the two streaming Workers.

| Upload | Buffered Hono | Streaming Hono | Streaming plain JS | Streaming Wasm | Wasm vs. Hono |
| --- | ---: | ---: | ---: | ---: | ---: |
| 16 KiB | 146.0 | 136.2 | 132.4 | 143.2 | +5.1% |
| 1 MiB | 258.2 | 296.1 | 302.0 | 377.9 | +27.6% |
| 8 MiB | 260.9 | 348.1 | 322.8 | 381.9 | +9.7% |
| 32 MiB | 268.1 | 356.8 | 343.7 | 397.5 | +11.4% |

Wasm beat streaming Hono in seven of eight rounds at 16 KiB and every round at larger sizes. Buffered Hono had the best median at 16 KiB. The [former bounded Wasm route](bounded.js), reproduced with the current binary, served 16 KiB at 124.1 MiB/s. It rejects larger test sizes, so it runs only on the first workload.

## CPU and memory

Each cell shows median main-thread CPU milliseconds per request and median peak workerd RSS in MiB. The [raw samples](../results/stream.json) include warm RSS, wall time, CPU time, and peak RSS.

| Upload | Buffered Hono | Streaming Hono | Streaming plain JS | Streaming Wasm |
| --- | ---: | ---: | ---: | ---: |
| 16 KiB | 0.080 / 76.0 | 0.086 / 76.1 | 0.089 / 72.6 | 0.081 / 80.4 |
| 1 MiB | 3.742 / 79.2 | 3.266 / 74.4 | 3.216 / 72.8 | 2.566 / 72.1 |
| 8 MiB | 30.103 / 120.5 | 22.518 / 77.4 | 24.226 / 76.5 | 20.440 / 77.1 |
| 32 MiB | 117.761 / 171.9 | 88.058 / 77.5 | 91.448 / 76.5 | 79.277 / 78.4 |

The [reader](../../examples/events/stream.js) uses a 32,457-byte buffer per active upload. The Wasm instance shares a fixed 64 KiB page across requests. Runtime allocations and I/O buffers also contribute to the process peak. At 32 MiB, streaming Wasm used 1.2% more peak RSS than streaming Hono. This run gives no evidence of a consistent memory advantage over streaming JS.

## Reproduce

Use the [SDK and Akashi setup](../../examples/events/README.md), Linux procfs, and Python 3. Run `npm run bench:stream` for three rounds. The recorded command pins the server and driver to separate CPU sets.

```sh
WORKERD_CPUS=4-7 ROUNDS=8 taskset -c 8-15 npm run bench:stream
```

The [driver](../stream.py) repeats a 16 KiB block of 256 padded 64-byte JSON lines. Every other record matches and contributes 17. The client sends a known Content-Length in 16 KiB writes and checks the status and exact response bytes on every upload. It reuses the block to avoid building a large client payload. The [Hono](hono.js) and [plain JS](plain.js) controls share [JSON.parse processing](js.js) and the same reader as Wasm. [Buffered Hono](buffered.js) calls `arrayBuffer()` and decodes the entire batch. All inputs use valid ASCII, unique keys, and canonical unsigned integers. See the [control limitations](README.md#what-the-controls-cover).

Each size, implementation, and round starts a fresh process. Launch order rotates. After 32 warm-up requests of 16 KiB, the client times 256, 8, 2, or 1 sequential requests respectively as size increases. CPU uses the main thread's Linux schedstat counter. Peak RSS uses VmHWM for the whole process including warm-up. The results cover a synthetic workload on a shared AMD Ryzen AI Max+ 395 with workerd 2026-12-16, Hono 5.0.3, and a 22,378-byte Wasm module. They do not measure deployed isolate memory, billable CPU time, or tail latency under concurrency. Check [Workers constraints](../../WORKERS.md) before choosing upload sizes for a deployment.
