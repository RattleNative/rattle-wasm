# Rason Direct vs. two Akashi latency scanners

Keep the specialized Akashi scanner for this report. With published source revisions, Rason Direct used **5.66–6.13 times** the specialized scanner's main-thread CPU and **1.71–1.98 times** the generic scanner's CPU on 1 MiB uploads. These local measurements do not predict Cloudflare production CPU, billing, or the speed of other Rason APIs.

All three modules serve the same [Worker](../examples/rason/http.js). They select uncached 2xx requests and aggregate unsigned durations. All use the same LF scanner, host window, JS adapter, and four-function interface. Each module also exports a standalone validator for differential testing. The HTTP handler only calls the report functions.

- **Specialized** uses [the Akashi latency schema](../examples/reports/latency.rt) with compile-time matching enabled.
- **Generic** builds the same schema with `SPECIALIZE=false`.
- **Direct** uses [typed Rason fields](../examples/rason/latency.rt) and calls `direct::from_slice` once per line. It skips unneeded values and builds no JSON tree. The temporary Rason source uses Akashi's 64-container depth limit.

## Published revisions

The [HTTP samples](results/parsers-http-public.json) use Akashi `5b0e011` and Rason `7341634`. Each row gives the median across nine rounds on CPU 9 with the driver on CPU 14. Peak RSS covers the whole workerd process. Initial linear memory measures the capacity of one Wasm instance.

| Variant | Wasm bytes | Initial memory | Flat 1 MiB CPU | Nested 1 MiB CPU | Peak MiB, flat / nested |
| --- | ---: | ---: | ---: | ---: | ---: |
| Specialized | 28,971 | 64 KiB | 0.853 ms | 1.308 ms | 82.29 / 82.33 |
| Generic | 22,979 | 64 KiB | 3.061 ms | 3.736 ms | 80.88 / 80.96 |
| Direct | 47,349 | 192 KiB | 5.228 ms | 7.398 ms | 83.13 / 84.06 |

The [Node samples](results/parsers-public.json) also show a gap without HTTP. For flat 16 KiB batches the medians were 6.26, 39.66, and 72.68 µs per call in table order. Nested batches took 13.16, 50.71, and 105.45 µs. The experiment includes the cost of reading a whole record even when only three fields matter.

## Earlier development runs

Two earlier runs used local Akashi revision `602ed63` with additional fast paths for single digits and whitespace. Both used the same Rason binary as the published comparison. The 64-byte results changed order between these runs. The following tables cover the development revision only.

### Local HTTP

Values are median workerd main-thread CPU in milliseconds per 1 MiB POST. The last column gives median peak process RSS in MiB in the same order as the timing columns.

| Worker CPU | JSON Lines | Specialized | Generic | Direct | Peak MiB, specialized / generic / Direct |
| ---: | --- | ---: | ---: | ---: | ---: |
| 6 | Flat | 1.560 | 5.457 | 8.093 | 82.30 / 80.99 / 83.18 |
| 6 | Nested | 1.322 | 3.619 | 7.352 | 82.34 / 80.90 / 83.50 |
| 9 | Flat | 1.141 | 4.227 | 6.500 | 82.36 / 80.91 / 83.30 |
| 9 | Nested | 1.604 | 6.426 | 9.784 | 82.23 / 80.75 / 84.20 |

[CPU 6 samples](results/parsers-http-cpu6.json) and [CPU 9 samples](results/parsers-http-cpu9.json) include wall time, peak RSS, and smaller bodies. At 16 KiB, Direct consumed 1.70–2.39 times the specialized CPU. Other jobs were active on this machine, and absolute timings varied considerably. Compare variants within the same run and input size.

[The HTTP driver](boundary.py) rotated three variants over nine rounds. Each sample started a fresh workerd process, warmed up with 48 requests, and used one persistent loopback connection for 32 measured 1 MiB requests or 512 smaller ones. Every response had to match the expected status and bytes. CPU comes from the main thread's Linux schedstat. VmHWM covers the entire process, including startup, runtime, and JIT memory. It cannot isolate parser allocations.

### Module costs and calls

| Variant | Wasm bytes | Initial linear memory | Flat 16 KiB µs/call | Nested 16 KiB µs/call |
| --- | ---: | ---: | ---: | ---: |
| Specialized | 29,285 | 64 KiB | 6.06 / 11.59 | 12.28 / 25.71 |
| Generic | 23,189 | 64 KiB | 38.16 / 70.99 | 46.68 / 90.49 |
| Direct | 47,349 | 192 KiB | 71.77 / 105.13 | 102.19 / 161.55 |

Each timing pair shows [CPU 6](results/parsers-cpu6.json) followed by [CPU 9](results/parsers-cpu9.json). [The Node driver](blocks.js) rotated implementations over six warmup and eighteen measured rounds. Calls include the input copy, Wasm execution, and reading the result. The table gives medians. The [arena profile](../examples/rason/README.md#scratch-allocation) accounts for the larger initial capacity. All three modules have zero imports.

Direct also took longer in both runs on unpadded rows, short rows, UTF-8, escaped text, arrays of numbers, and long ASCII. For the roughly 16 KiB fixture with ignored numeric arrays, Direct took 198–228 µs and the specialized scanner took 11–14 µs. For the 12,447-byte long ASCII fixture, the gap narrowed to 2.82–3.63 µs versus 2.48–2.63 µs.

A useful follow-up would measure two costs independently. [Rason's `from_slice`](https://github.com/relationalproof/rason/blob/73416344b413bd415e34b2e5bfaf83c8d30e5ee6/src/parser/direct.rt#L67) initializes its header cache per record, so repeated rows cannot share those hints. A batch API could test reuse within one borrowed window. Separately, profiling `Input::skip` on the numeric fixture could explain the large gap there. The measurements above do not isolate either cost.

## Reproduction

Use the [SDK setup](../README.md#quick-start) with Rattle `5584ef6` and compiler ID `178810e5606b0129`. Point `AKASHI` at [Akashi `5b0e011`](https://github.com/relationalproof/akashi/tree/5b0e0112a2b2deefc75f1ce04a6750d537b19376). Its source and hello example match the compatibility suite checkout `74d79b0`. The Rason build extracts [`7341634`](https://github.com/relationalproof/rason/tree/73416344b413bd415e34b2e5bfaf83c8d30e5ee6) from local Git history. No sibling sources are edited.

The host used an AMD Ryzen AI Max+ 395, Node.js 26.13.1, workerd 2026-12-16, and V8 16.0.141.12. HTTP measurements need Python 3 and Linux procfs. Choose available CPUs on your machine.

```sh
export AKASHI=/path/to/akashi
export RASON=/path/to/rason
npm run test:rason
sha256sum -c bench/results/parsers-public.sha256
ROUNDS=9 WORKERD_CPUS=9 taskset -c 14 python3 bench/boundary.py --parsers
taskset -c 9 node bench/blocks.js --parsers
```

The equivalent npm commands `npm run bench:parsers` and `npm run bench:parsers:http` rebuild the modules and write `build/parsers.json` and `build/parsers-http.json` respectively. The output field `baseline` records the Rason revision. The HTTP names `latency`, `latency-generic`, and `rason` correspond to specialized, generic, and Direct.
