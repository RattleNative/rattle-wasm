# Resuming SIMD scans in mixed numeric arrays

A single Boolean among 750 exponent values used to send the whole array through element-by-element parsing. Moving that Boolean from the start to the middle or end now costs **876–956 µs** of main-thread CPU per HTTP request in local workerd. The same three requests took **12,566–13,076 µs** with the prior Hybrid scanner. That is a **13.36–14.50×** speedup over the prior scanner and **2.52–2.78×** over Hono.

Across all 26 inputs the median of the per-input CPU ratios was **1.02× over prior Hybrid** and **2.44× over Hono**. Hono used 1.13–3.25 times as much CPU per request. No HTTP case reached 10× against Hono. The scanner validates the ignored array without materializing its elements. The comparison applies to this report and does not predict performance when an application needs the array values.

- Flat and nested HTTP requests changed by less than 1%. Padded literals had the largest CPU increase at 1.2%.
- After 1,024 integers, appending a Boolean, decimal, or object reduced CPU by 25.5–27.6% versus prior Hybrid. A Boolean after 750 spaced integers reduced CPU by 79.6%.
- The module shrank from 32,422 to 31,808 bytes. Both modules reserve one 64 KiB linear memory page. Median peak RSS across 156 processes per variant was 82.54 MiB for prior Hybrid, 82.67 MiB for current Hybrid, and 83.30 MiB for Hono. These small differences in whole-process memory cannot establish a per-isolate saving.

## HTTP and synchronous measurements

The first three timing columns give median microseconds of main-thread CPU per request in workerd 2026-12-16. Both HTTP ratios divide the named control by current Hybrid. The last two ratios compare synchronous Node.js calls over one block, including the binding copy for Wasm. JS runs the Hono handler's aggregation function without Fetch or routing. Larger ratios favor current Hybrid.

The [fixtures](scan-inputs.js) include the staging rows with and without trailing spaces. The remaining rows have no padding. Short integer runs have 128 elements and long ones have 1,024. The exponent position tests insert one `false` before, halfway through, or after 750 copies of `1e+2`. All three use the same number of records and bytes. Compare implementations within a row because body sizes and record counts vary across rows.

| Input | HTTP bytes | Prior µs | Current µs | Hono µs | HTTP prior / current | HTTP Hono / current | Node prior / current | Node JS / current |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| flat | 1,048,576 | 858.3 | 861.2 | 2,423.9 | 1.00× | 2.81× | 0.97× | 6.64× |
| flat compact | 761,856 | 707.3 | 704.0 | 2,291.2 | 1.00× | 3.25× | 0.96× | 6.82× |
| nested | 1,048,576 | 1,334.9 | 1,339.6 | 3,403.4 | 1.00× | 2.54× | 0.98× | 4.53× |
| nested compact | 995,328 | 1,261.0 | 1,270.8 | 3,372.7 | 0.99× | 2.65× | 0.98× | 4.77× |
| mixed | 1,048,576 | 1,232.6 | 1,220.9 | 2,555.5 | 1.01× | 2.09× | 1.02× | 4.00× |
| mixed compact | 860,160 | 1,117.9 | 1,103.0 | 2,417.5 | 1.01× | 2.19× | 0.97× | 4.14× |
| exponents | 1,048,576 | 964.4 | 891.7 | 1,830.0 | 1.08× | 2.05× | 1.12× | 5.35× |
| exponents compact | 858,112 | 858.8 | 788.5 | 1,688.6 | 1.09× | 2.14× | 1.16× | 5.64× |
| literals | 1,048,576 | 929.6 | 941.0 | 1,091.1 | 0.99× | 1.16× | 0.96× | 1.82× |
| literals compact | 741,376 | 794.4 | 789.4 | 895.6 | 1.01× | 1.13× | 1.02× | 1.79× |
| integers | 1,046,016 | 804.3 | 788.5 | 1,937.9 | 1.02× | 2.46× | 1.07× | 6.36× |
| negative | 1,046,528 | 866.0 | 853.1 | 1,616.1 | 1.02× | 1.89× | 1.03× | 3.91× |
| decimals | 1,045,120 | 915.5 | 912.4 | 2,457.3 | 1.00× | 2.69× | 0.98× | 8.41× |
| signed decimals | 1,019,008 | 848.9 | 831.2 | 2,092.2 | 1.02× | 2.52× | 1.02× | 8.20× |
| spaces | 1,041,152 | 1,269.8 | 1,145.0 | 1,712.0 | 1.11× | 1.50× | 1.18× | 2.41× |
| alternating | 1,024,000 | 1,458.7 | 1,423.0 | 1,876.1 | 1.03× | 1.32× | 0.96× | 1.90× |
| short late literal | 1,030,400 | 1,064.1 | 802.2 | 2,340.9 | 1.33× | 2.92× | 1.88× | 6.64× |
| long integers | 1,039,872 | 758.8 | 746.8 | 1,590.4 | 1.02× | 2.13× | 1.25× | 7.06× |
| late literal | 1,041,408 | 1,001.7 | 746.3 | 1,981.0 | 1.34× | 2.65× | 2.54× | 8.59× |
| late decimal | 1,040,896 | 1,007.9 | 729.6 | 1,577.7 | 1.38× | 2.16× | 2.49× | 6.97× |
| late object | 1,040,640 | 1,008.1 | 743.7 | 2,003.2 | 1.36× | 2.69× | 2.55× | 8.56× |
| spaced then literal | 974,848 | 4,662.3 | 951.8 | 1,656.7 | 4.90× | 1.74× | 8.33× | 2.62× |
| long exponents | 973,312 | 975.4 | 867.1 | 2,103.8 | 1.12× | 2.43× | 1.25× | 7.11× |
| exponents early | 974,848 | 12,566.2 | 876.5 | 2,440.7 | 14.34× | 2.78× | 28.53× | 7.44× |
| exponents middle | 974,848 | 12,778.7 | 956.3 | 2,411.6 | 13.36× | 2.52× | 23.86× | 6.25× |
| exponents late | 974,848 | 13,076.2 | 901.7 | 2,412.3 | 14.50× | 2.68× | 27.73× | 7.20× |

## How the scanner resumes

The [integer and decimal loops](../examples/json/runs.rt) return a cursor after a verified comma or closing bracket. An integer followed by a dot or exponent can still change meaning, so the scanner leaves that element pending. A comma always requires another value. The same integer cursor also feeds the staged Rason Mixed parser.

The [numeric loop](../examples/json/scan.rt) validates whitespace, signs, decimal points, and exponents. It uses the first byte outside those masks to locate a possible closing bracket. A bracket in a quoted string cannot end the run because the quote stops the scan first. A partial final block can be loaded again against the bracket boundary. A mixed block can return to the structural parser with the pending number. This removes the separate search for a closing bracket and avoids replaying completed runs. A single long unfinished token can still be read more than once.

The scanner keeps only the current block's masks and the existing depth stack. The [tests](../test/rason.js) cover handoffs at all 32 byte offsets, including trailing commas, invalid exponents, mixed elements, and arrays before or after the selected fields.

## Reproduce

Follow the [Akashi setup](../examples/events/README.md) and use a checkout with history through `51050fd`. The [build script](scan.sh) compiles both Hybrid revisions with the same SDK. These runs used Rattle `5584ef6` and Akashi `5b0e011`.

```sh
npm run sdk
taskset -c 1 npm run bench:numeric
ROUNDS=6 WORKERD_CPUS=9 taskset -c 14 npm run bench:numeric:http
sha256sum -c bench/results/numeric.sha256
```

The [Node driver](scan.js) rotates six jobs through six warm-up and 18 measured rounds. The [synchronous samples](results/numeric.json) include the resident, copy, and empty-call controls. The [HTTP driver](scan.py) repeats each block 64 times. Each variant starts first twice across six rounds, with a fresh process, 48 warm-ups and 32 timed requests per round. Every request checks status and exact response bytes. The [HTTP samples](results/numeric-http.json) include wall time, Linux main-thread CPU, and peak process RSS. The three Workers share the same stream reader. Hono uses [JSON.parse](events/stats.js) on valid UTF-8 rows with unique keys and canonical integers in the measured fields.

The shared host used an AMD Ryzen AI Max+ 395 and Node.js 26.13.1. Small differences may reflect JIT and scheduling variation. This experiment used local workerd. Deployed Cloudflare results for the earlier scanner are available in the [runtime comparison](staging/runtime.md).
