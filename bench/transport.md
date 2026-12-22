# RGBA transport and routing in local workerd

Keep the four-window BYOB reader for large RGBA uploads when the extra request-local buffer fits. A literal Fetch switch saved **1.8%** of median CPU against Hono at 1 MiB. Its larger advantage was bundle size. A slightly larger read buffer saved one read but only **0.8%** of median CPU with Hono. Neither finding warrants changing the public router or the single-window default.

## Reader and router comparison

All ten [Workers](transport.js) serve the same three literal POST paths with the same 33,936-byte SIMD module, one 64 KiB Wasm page, and the same response bytes. The direct implementation switches on the pathname of a parsed URL. Its bundle omits Hono. This tests the cost of dispatch on these literal routes only. It does not implement Hono's general routing or middleware behavior.

Median workerd main-thread CPU in microseconds per complete HTTP request. Peak memory is the median process high-water mark in KiB for the 1 MiB case. The last two columns use a separate [instrumented build](transport-probe.js) for 1 MiB requests.

| Reader | 16 KiB Hono | 16 KiB direct | 1 MiB Hono | 1 MiB direct | Hono peak | Direct peak | Reads | Wasm calls |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Four-window BYOB | 44.33 | 43.97 | 408.85 | 401.39 | 85,708 | 84,414 | 9 | 33 |
| Default reader, reblocked | 60.87 | 60.17 | 1,442.00 | 1,434.68 | 136,720 | 135,730 | 258 | 33 |
| Default reader, direct chunks | 57.02 | 57.29 | 1,437.38 | 1,436.95 | 137,184 | 135,952 | 258 | 257–434 |
| BYOB, 128 KiB plus four bytes | 43.77 | 43.00 | 405.48 | 401.04 | 87,670 | 86,350 | 8 | 40 |
| Whole body | 38.14 | 37.51 | 629.44 | 634.59 | 110,976 | 110,446 | 1 | 33 |

With the existing BYOB path, direct Fetch used less CPU in 19 of 20 rounds on large requests and 11 of 20 on small requests. The small difference on 16 KiB is inconclusive. Peak RSS includes the host runtime. See the [Cloudflare comparison](staging/transport.md) for isolate measurements.

### How the readers differ

- The [shared reader](../worker/windows.js) uses Workers' [readAtLeast](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/) with a 130,912-byte request-local buffer. Each full read yields four 32,728-byte windows. After eight full reads, 1,280 bytes remain.
- The [default reader](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreamdefaultreader/) returned many smaller chunks. Reblocking copies them into a request-local window first. Direct consumption sends each complete run of pixels straight to the binding and carries up to three trailing bytes between reads. Both paths still copied exactly one input length into Wasm. Avoiding the intermediate copy did little for the cost of 258 asynchronous reads.
- The alternative BYOB reader requests 131,076 bytes and reuses the transferred view. A short final read signals EOF, even when the returned done flag is false. Processing the remainder of each read immediately adds seven kernel calls. The hint can shrink the first allocation, but it never determines when to stop. The [tests](../test/transport.test.js) exercise incorrect hints, error paths, fragmented pixels, and concurrent requests.
- The whole-body control calls [Request.arrayBuffer()](https://developers.cloudflare.com/workers/runtime-apis/request/) once and processes the resulting bytes in bounded Wasm windows. This holds the full input in JavaScript memory. The table counts JS read calls including EOF, so one whole-body call can include many internal reads. Chunk counts vary by transport and runtime.

## When buffering helps

A separate [ten-round sweep](results/transport-sizes.json) measured Hono with fixed-size inputs. The CPU crossover fell between 128 and 256 KiB on this host. This does not establish a Cloudflare cutoff. An endpoint would need an independently enforced upload bound before choosing whole-body buffering. The experiment used known test inputs and did not change request handling in the examples.

| KiB | BYOB CPU µs | Whole-body CPU µs | BYOB peak KiB | Whole-body peak KiB |
| ---: | ---: | ---: | ---: | ---: |
| 4 | 40.47 | 33.94 | 81,372 | 81,958 |
| 16 | 44.46 | 38.68 | 84,598 | 85,308 |
| 32 | 56.89 | 48.12 | 79,296 | 78,508 |
| 64 | 78.33 | 69.22 | 82,756 | 82,052 |
| 128 | 110.31 | 97.35 | 88,560 | 89,442 |
| 256 | 158.43 | 171.79 | 87,826 | 105,424 |
| 512 | 237.45 | 260.94 | 86,426 | 109,198 |
| 1,024 | 411.03 | 638.75 | 85,678 | 110,974 |

## Reproduce

Use the [fused prerequisites](../examples/fused/README.md), Python 3.9+, Linux procfs, and two available CPUs. The [driver](transport.py) rotates the order of fresh workerd processes, warms up each with 48 requests, and checks every response. One persistent HTTP client sends 512 timed requests up to 16 KiB and 64 above it. The probe uses eight separate requests per reader and input size outside the timed runs.

```sh
ROUNDS=20 WORKERD_CPUS=4 taskset -c 7 npm run bench:pixels:transport
ROUNDS=10 WORKERD_CPUS=4 taskset -c 7 python3 bench/transport.py --sizes
```

The [main samples](results/transport.json) and size sweep used workerd 2026-12-16 on an AMD Ryzen AI Max+ 395. A [ten-round pilot](results/transport-busy.json) used CPUs 9 and 14 during a large change in host load. Its large Hono BYOB samples ranged from 407 to 1,120 µs. We kept that run separate and repeated the full comparison on less busy cores. The pilot probe preceded a fix to pass through a standard BYOB view when Workers' readAtLeast is unavailable. workerd used readAtLeast in both runs.
