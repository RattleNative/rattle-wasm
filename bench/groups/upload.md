# Upload timing for independent JS and Wasm Workers

**The previous 259 ms client penalty for Wasm at eight concurrent uploads did not repeat.** With the same Fetch workload, the JS and Wasm client medians were 701 and 676 ms. The difference in means was only 1.9 ms in favor of Wasm. The Wasm p95 was still higher at 981 vs. 906 ms.

Client writes occupied most of the elapsed time in all four modes. In the eight-client pooled comparison, Wasm averaged 21.2 ms longer end to end. The write interval averaged 25.0 ms longer, while the wait for headers after writing was 3.7 ms shorter. Worker wall time averaged 6.9 ms less. This points to variability during upload as a priority for investigation. It does not identify a particular network component or prove the cause of the earlier result.

## Method

The [isolated Workers](isolated.md) previously showed a latency reversal at eight clients. This follow-up reused both deployed artifacts byte for byte, with fresh Worker names and the same 16 cumulative groups. The [client](../staging/upload.js) ran on Node.js 24.18.0 against two independent origins through DFW on December 27, 2026. Every timed request sent the same 1 MiB of JSON Lines with a known Content-Length. Every response had to match the expected JSON exactly.

| Mode | Connection policy | Body and timing source |
| --- | --- | --- |
| fetch | Node Fetch manages the pool | Original string body. Undici sendHeaders and bodySent diagnostics. |
| pooled | HTTP/1.1 keep-alive pool | One prebuilt buffer passed to end. Socket and finish events. |
| fresh | New socket per request | Same buffer and HTTP client as pooled with the agent disabled. |
| chunks | Same pool as pooled | Sixteen 64 KiB writes with backpressure. Same Content-Length and finish event. |

The chunks case changes application write size. It does not force HTTP chunked encoding or control the packet or read sizes seen at the edge. The two pools are independent. Fetch reuse means its socket was seen earlier in the same client process. For the controlled modes, the client recorded Node's reusedSocket flag. A fresh TCP connection need not imply a full TLS handshake.

The [first four-client run](../results/group-upload-a4.json), [first eight-client run](../results/group-upload-b8.json), [second eight-client run](../results/group-upload-c8.json), and [last four-client run](../results/group-upload-d4.json) each used a new client process. Each origin received one 16 KiB warm-up burst per pool at full concurrency. Each of four timed rounds rotated the four modes through a balanced order. For any given mode, the first origin was JS, Wasm, Wasm, then JS. A burst finished before the next started. This design compares adjacent bursts and cannot guarantee identical network conditions.

All 864 responses were correct, including 768 timed calls. The collector joined each invocation log to the client observation before dropping request identifiers. The [validator](upload-stats.js) checks the schedule, lane coverage, outcomes, and monotonic timestamps.

## Where the client waited

All times are milliseconds. Ready includes client preparation, queueing, and any connection setup up to the Fetch sendHeaders event or an available HTTP socket. Write ends at bodySent or finish. This marks a local transport event and does not acknowledge receipt at Cloudflare. Wait spans the remaining interval until the client has response headers. Drain ends after consuming the response text.

The Worker wall column comes from invocation logs at whole-millisecond resolution. It can overlap client phases and must not be added to them. The component medians need not sum to the median total. Each row has 32 timed calls at four clients or 64 at eight, with nearest-rank percentiles.

| Clients | Mode | Worker | Reused | Ready p50 | Write p50 | Wait p50 | Drain p50 | Worker wall p50 | Total p50 | Total p95 |
| ---: | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | fetch | jsbins | 16/32 | 9.86 | 469.56 | 89.86 | 0.36 | 13.00 | 615.14 | 988.15 |
| 4 | fetch | wasmbins | 16/32 | 9.34 | 418.51 | 75.61 | 0.33 | 8.00 | 528.36 | 814.81 |
| 4 | pooled | jsbins | 32/32 | 1.47 | 512.41 | 79.60 | 0.21 | 13.00 | 597.24 | 789.23 |
| 4 | pooled | wasmbins | 32/32 | 1.35 | 525.37 | 71.02 | 0.23 | 6.00 | 597.10 | 799.01 |
| 4 | fresh | jsbins | 0/32 | 60.22 | 427.59 | 80.31 | 0.24 | 15.00 | 604.02 | 880.27 |
| 4 | fresh | wasmbins | 0/32 | 60.54 | 360.38 | 71.41 | 0.22 | 8.00 | 498.44 | 809.33 |
| 4 | chunks | jsbins | 32/32 | 0.52 | 518.25 | 80.37 | 0.21 | 11.00 | 596.20 | 651.53 |
| 4 | chunks | wasmbins | 32/32 | 0.52 | 524.44 | 68.87 | 0.21 | 6.00 | 595.33 | 710.38 |
| 8 | fetch | jsbins | 32/64 | 15.98 | 591.68 | 81.84 | 0.32 | 13.00 | 701.40 | 906.39 |
| 8 | fetch | wasmbins | 32/64 | 15.62 | 557.80 | 75.12 | 0.30 | 6.00 | 675.96 | 981.16 |
| 8 | pooled | jsbins | 64/64 | 2.64 | 588.95 | 82.72 | 0.20 | 12.00 | 671.96 | 929.98 |
| 8 | pooled | wasmbins | 64/64 | 2.56 | 603.21 | 75.90 | 0.20 | 7.00 | 693.57 | 949.45 |
| 8 | fresh | jsbins | 0/64 | 64.43 | 537.44 | 85.25 | 0.19 | 12.00 | 686.20 | 948.20 |
| 8 | fresh | wasmbins | 0/64 | 65.92 | 455.91 | 79.15 | 0.19 | 7.00 | 610.12 | 933.70 |
| 8 | chunks | jsbins | 64/64 | 0.85 | 569.00 | 82.54 | 0.19 | 12.00 | 649.04 | 787.01 |
| 8 | chunks | wasmbins | 64/64 | 0.96 | 578.05 | 76.87 | 0.18 | 6.00 | 656.80 | 886.22 |

Fetch reused half the timed sockets for each Worker. The two pooled modes reused all of them. Fresh requests used a new socket every time. At eight clients, the median ready interval for fresh requests was about 65 ms, compared with about 3 ms for pooled requests. This saving did not consistently transfer to the total because write durations varied more. Median response drain time was below 0.4 ms in every case.

## Differences between Workers

The following values subtract the JS mean from the Wasm mean, in milliseconds. Negative values favor Wasm. The first four columns of deltas sum to the total before rounding. The last column counts adjacent burst pairs where Wasm had a lower median total. A burst is one concurrent POST per lane to a single origin.

| Clients | Mode | Ready | Write | Wait | Drain | Total | Worker wall | Bursts lower |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | fetch | -1.02 | -58.30 | -23.60 | -0.05 | -82.97 | -6.22 | 5/8 |
| 4 | pooled | -0.20 | 23.15 | -5.74 | 0.02 | 17.23 | -7.19 | 2/8 |
| 4 | fresh | -0.12 | -29.17 | -19.55 | -0.04 | -48.88 | -6.81 | 6/8 |
| 4 | chunks | -0.01 | 23.30 | -8.14 | 0.01 | 15.16 | -5.59 | 2/8 |
| 8 | fetch | 0.34 | 2.91 | -5.11 | -0.03 | -1.89 | -6.83 | 6/8 |
| 8 | pooled | -0.06 | 25.01 | -3.73 | -0.01 | 21.21 | -6.89 | 2/8 |
| 8 | fresh | 5.24 | -35.82 | -5.18 | 0.02 | -35.73 | -4.75 | 5/8 |
| 8 | chunks | 0.21 | 21.61 | -6.60 | 0.00 | 15.23 | -7.39 | 4/8 |

With both pooled modes, the write interval was longer for Wasm at both concurrency levels. With fresh connections it was shorter. The lower Worker wall times were consistent across modes. HTTP request processing and client writes can overlap, so the measurements cannot separate the effects of local buffering, network conditions, or downstream flow control.

## Order and repeatability

Client medians in milliseconds by position in each pair show how much the ranking depends on timing. Each origin went first twice per mode per run.

| Clients | Mode | JS first | JS second | Wasm first | Wasm second |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | fetch | 712.4 | 566.9 | 528.4 | 519.5 |
| 4 | pooled | 605.9 | 584.1 | 606.9 | 594.4 |
| 4 | fresh | 516.2 | 611.2 | 500.7 | 493.3 |
| 4 | chunks | 583.6 | 596.2 | 592.1 | 599.0 |
| 8 | fetch | 705.9 | 669.3 | 673.7 | 676.0 |
| 8 | pooled | 695.4 | 667.0 | 693.6 | 688.2 |
| 8 | fresh | 719.6 | 559.5 | 610.1 | 595.1 |
| 8 | chunks | 648.4 | 649.0 | 665.8 | 647.0 |

For Fetch, the two eight-client runs differed in direction. Each cell below is a median in milliseconds. The Worker wall median was lower for Wasm in both runs.

| Run | Clients | JS write | JS wall | JS total | Wasm write | Wasm wall | Wasm total |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 4 | 469.6 | 14.0 | 615.1 | 427.9 | 9.0 | 575.9 |
| 2 | 8 | 597.6 | 12.0 | 704.3 | 597.7 | 6.0 | 708.8 |
| 3 | 8 | 570.4 | 13.0 | 697.1 | 545.5 | 7.0 | 637.9 |
| 4 | 4 | 416.6 | 12.0 | 566.9 | 406.4 | 7.0 | 504.8 |

### Does streaming help?

The 64 KiB writer reduced the pooled eight-client Wasm p95 from 949 to 886 ms across both runs combined. A closer look at individual runs shows that Wasm benefited in only two of four runs. At four clients each run has only 16 observations per mode and origin, so its nearest-rank p95 is the maximum.

| Run | Clients | JS pooled p95 | JS chunks p95 | Wasm pooled p95 | Wasm chunks p95 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 4 | 806.0 | 669.1 | 799.0 | 802.0 |
| 2 | 8 | 930.0 | 728.5 | 949.4 | 886.2 |
| 3 | 8 | 940.9 | 913.4 | 955.1 | 993.9 |
| 4 | 4 | 789.2 | 646.3 | 865.9 | 710.4 |

Keep the current Worker reader. A [deterministic BYOB test](../../test/group-isolated.test.js) verifies that both implementations consume four complete 32,192-byte windows before requesting a second read, with identical reduction boundaries for the full upload. This checks the adapters under controlled input. It cannot reveal when Cloudflare first makes bytes available. The measurements do not justify switching every client to 64 KiB writes or disabling keep-alive.

## Reproduce

Use the [deployment and local validation instructions](../staging/README.md#trace-client-uploads-and-connection-reuse). Run the following from the repository root to exercise the tests and recompute the tables from the sanitized invocation records.

```sh
npm run test:groups
node bench/groups/upload-report.js
```
