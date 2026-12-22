# Streaming word counts and JSON scans

Changing how the Worker reads the upload saved more CPU than changing how the word counter classifies bytes. For a 1 MiB body with varying word lengths, the same Wasm binary went from **2,272 to 494 µs** per request in local workerd. Hono with the same new reader used 2,139 µs. Hono used 4.33 times as much CPU as the Wasm Worker. A separate synchronous Node.js comparison reached 12.01× on that input. None of the HTTP comparisons reached 10×.

## Word counts in workerd

Median main-thread CPU in microseconds per request across six rounds. The [iterator](https://github.com/RattleNative/rattle-wasm/blob/d27df74/examples/words/stream.js) and [BYOB](../examples/words/stream.js) Workers use identical Wasm. The [Hono control](bytes/words-stream.js) uses the same BYOB reader and a scalar JS counter. All three return identical line, word, and byte counts.

| Input | Bytes | Iterator Wasm | BYOB Wasm | BYOB Hono | Iterator / BYOB Wasm | Hono / BYOB Wasm |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Variable word lengths | 1,048,576 | 2,271.9 | 493.6 | 2,138.5 | 4.60× | 4.33× |
| Repeated ASCII | 1,048,320 | 2,414.8 | 513.4 | 1,957.1 | 4.70× | 3.81× |
| Repeated UTF-8 | 1,048,320 | 2,342.1 | 503.0 | 1,941.2 | 4.66× | 3.86× |
| One continuous word | 1,048,576 | 2,374.1 | 495.0 | 1,424.1 | 4.80× | 2.88× |

Median peak process RSS across these four cases ranged from 141.56 to 141.99 MiB for the iterator, 79.74 to 79.92 MiB for BYOB Wasm, and 80.29 to 80.75 MiB for BYOB Hono. This includes the runtime and warm-up. Both Wasm variants have one fixed 64 KiB page. Local RSS does not measure a deployed isolate's memory use.

The iterator accepted whatever chunk size the stream provided. The new adapter asks [Cloudflare's BYOB reader](https://developers.cloudflare.com/workers/runtime-apis/streams/readablestreambyobreader/) to fill a 32,728-byte view. It processes the partial final window, reuses transferred storage, and keeps the previous byte's classification across calls. This bounds the window while letting the same Wasm instance serve concurrent uploads.

## JSON Lines in workerd

These Workers use the existing [event reader](../examples/events/stream.js). The prior and current builds use the same hybrid array scanner. Only the root object's trailing whitespace check changed. It now consumes 32 spaces at a time with SIMD, then eight at a time with word comparisons. The scalar path validates the remainder, including tabs, CR, and invalid suffixes.

| Input | Bytes | Prior µs | Current µs | Hono µs | Hono / current |
| --- | ---: | ---: | ---: | ---: | ---: |
| Flat | 1,048,576 | 947.0 | 872.9 | 2,507.0 | 2.87× |
| Flat compact | 761,856 | 716.4 | 709.5 | 2,309.3 | 3.25× |
| Nested | 1,048,576 | 1,351.7 | 1,336.0 | 3,451.5 | 2.58× |
| Nested compact | 995,328 | 1,299.4 | 1,278.2 | 3,425.9 | 2.68× |
| Mixed | 1,048,576 | 1,320.8 | 1,253.1 | 2,588.9 | 2.07× |
| Mixed compact | 860,160 | 1,170.2 | 1,143.1 | 2,458.8 | 2.15× |
| Exponents | 1,048,576 | 1,049.8 | 985.8 | 1,847.1 | 1.87× |
| Exponents compact | 858,112 | 870.3 | 867.5 | 1,691.0 | 1.95× |
| Literals | 1,048,576 | 1,034.4 | 938.3 | 1,101.0 | 1.17× |
| Literals compact | 741,376 | 783.1 | 775.5 | 890.9 | 1.15× |

Compact inputs remove only the ASCII spaces before LF, preserving the row count. Their CPU differences from the prior version were within 2.4%. Padded literals saw the largest reduction at 9.3%. The latency module grew from 31,904 to 32,422 bytes. The [deployed three-way results](staging/hybrid.md) describe the earlier build.

## Synchronous calls in Node.js

Median nanoseconds per block, rounded to the nearest nanosecond. Empty and resident calls use the export and result reads with zero bytes or preloaded input. Copy measures a write and a last-byte read. Both Wasm bindings include the copy, call, and result handling. JS uses the same functions as the Hono controls without Fetch or routing.

| Input | Empty | Copy | Resident | Prior Wasm | Current Wasm | JS | JS / current |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat | 13 | 93 | 5,812 | 6,148 | 5,918 | 39,936 | 6.75× |
| Nested | 16 | 103 | 13,045 | 12,873 | 13,157 | 59,981 | 4.56× |
| Mixed | 16 | 83 | 11,639 | 12,750 | 11,686 | 44,296 | 3.79× |
| Exponents | 16 | 85 | 7,517 | 8,654 | 7,618 | 34,265 | 4.50× |
| Literals | 16 | 82 | 6,064 | 7,975 | 6,148 | 10,152 | 1.65× |
| Variable word lengths | 14 | 108 | 1,256 | 1,569 | 1,361 | 16,350 | 12.01× |
| Repeated ASCII | 14 | 82 | 1,254 | 1,540 | 1,322 | 11,223 | 8.49× |
| Repeated UTF-8 | 14 | 82 | 1,251 | 1,523 | 1,318 | 11,119 | 8.44× |
| One continuous word | 14 | 81 | 1,243 | 1,521 | 1,306 | 10,888 | 8.33× |

The [word kernel](../examples/words/src/lib.rt) now subtracts nine with wrapping SIMD arithmetic and compares unsigned bytes to four. This detects the five whitespace bytes from 9 through 13. Combining that mask with the space mask before extraction reduced the binary from 1,459 to 1,401 bytes. The old kernel already used SIMD. The four word cases used 13–14% less binding time after the change. Empty calls and copies are independent controls. Subtracting them from a full call would conflate loop and JIT costs.

## Reproduction

Follow the [Akashi setup](../examples/events/README.md). Rebuild the SDK to include wrapping SIMD arithmetic. The [build script](scan.sh) needs the history containing `1061338` and `d27df74`. It compiles both kernel revisions with the same SDK. No standalone Rason checkout is needed.

```sh
npm run sdk
taskset -c 1 npm run bench:scan
ROUNDS=6 WORKERD_CPUS=9 taskset -c 14 npm run bench:scan:http
sha256sum -c bench/results/scan-stream.sha256
```

The [Node driver](scan.js) rotates six jobs through six warm-up and 18 measured rounds. The [samples](results/scan-stream.json) include all compact inputs. The [HTTP driver](scan.py) repeats each [block](scan-inputs.js) 64 times and checks status and response bytes for every request. Each variant uses a new workerd process per round, 48 warm-ups and 32 timed requests over loopback. The [HTTP samples](results/scan-stream-http.json) include Linux main-thread CPU, wall time, and peak RSS. Each variant starts first twice.

Host details were AMD Ryzen AI Max+ 395, Node.js 26.13.1, Hono 5.0.3, workerd 2026-12-16, and V8 16.0.141.12. Other jobs ran on the shared host. Small differences can reflect scheduling and JIT variability. These results cover local execution only. The [Cloudflare runtime trial](staging/runtime.md) tests the shared reader on deployed Workers.
