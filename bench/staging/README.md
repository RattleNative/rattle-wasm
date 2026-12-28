# Cloudflare staging measurements

These measurements predate event specialization. See the [specialized matcher results](../events/schema.md), [one-pass statistics comparison](../events/stats.md), [nested upload results](../events/nested.md), and [fixed versus adaptive stream windows](../events/boundary.md#cloudflare-workers) for later trials.

On December 20, 2026 (US Central time), two temporary Workers served **984 verified requests** through DFW. Both used the [same streaming reader](../../examples/events/stream.js). For 1 MiB JSON Lines uploads, the mean CPU time reported by Workers Logs was 14.7% lower in Wasm at four concurrent requests and 19.5% lower at eight. The smaller workloads often took less than the reporting resolution. Memory usage varied with the percentile.

## 1 MiB uploads

Times are in milliseconds. Paired values are p50 / p95. Each request carried 16,384 records, half matching. Each implementation received 32 timed requests at concurrency four and 64 at concurrency eight.

| Concurrency | Worker | Client latency | Worker wall time | Worker CPU | Mean CPU |
| ---: | --- | ---: | ---: | ---: | ---: |
| 4 | Hono | 586.7 / 944.7 | 16 / 24 | 7 / 14 | 7.84 |
| 4 | Wasm | 294.4 / 816.6 | 13 / 24 | 6 / 11 | 6.69 |
| 8 | Hono | 725.1 / 1138.1 | 15 / 27 | 7 / 13 | 8.27 |
| 8 | Wasm | 695.3 / 1127.6 | 13 / 23 | 6 / 11 | 6.66 |

At four concurrent requests the large client latency difference far exceeded the difference in Worker wall time. At eight the client p95 values were close. Network and client timing limit what we can infer about runtime performance. Both implementations had CPU p95 above 10 ms. Check the [Workers CPU limits](https://developers.cloudflare.com/workers/platform/limits/#cpu-time) before choosing a request size for a Free account.

## Smaller requests

Client p50 / p95 in milliseconds. Both implementations recorded a CPU p50 of zero on every input below. [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/) round durations down to whole milliseconds. The means above use those integer observations and exclude startup. They cannot establish exact billed CPU costs.

| Input | Hono, 4 | Wasm, 4 | Hono, 8 | Wasm, 8 |
| --- | ---: | ---: | ---: | ---: |
| Invalid document suffix | 43.1 / 113.0 | 37.9 / 114.5 | 54.6 / 138.0 | 54.3 / 401.1 |
| Return an array | 38.1 / 71.1 | 36.6 / 364.1 | 51.9 / 130.3 | 44.7 / 173.6 |
| Malformed rows | 38.5 / 290.4 | 33.5 / 113.5 | 60.1 / 340.4 | 70.7 / 208.7 |
| 16 KiB JSON Lines | 38.6 / 269.4 | 36.3 / 264.4 | 64.4 / 220.6 | 86.1 / 190.9 |

The array response had worse p95 in Wasm at both concurrency levels. Small samples and a single location make these observations sensitive to outliers. A longer multi-location trial would help distinguish transport effects from a repeatable regression.

## Isolate memory and startup

[Workers Analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) provided [548 adaptive samples](../results/staging-metrics.json) across all cases, including initial and warm-up calls. We computed nearest-rank memory percentiles with [sampleInterval weights](https://developers.cloudflare.com/analytics/sql-api/sql-reference/functions/). Startup figures use observed nonzero `startupCpuTimeUs` samples. Each measures CPU spent starting a new isolate. These few observations provide limited evidence about cold starts.

| Worker | Samples | Isolate memory p50 / p95 | Linear memory | Observed starts | Startup CPU p50 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Hono | 298 | 2.686 / 4.186 MiB | 0 | 9 | 7.099 ms |
| Wasm | 250 | 2.518 / 4.389 MiB | 64 KiB | 8 | 6.334 ms |

Isolate memory is shared across concurrent work and measured at invocation end. Peak memory within a request remains unknown. Wasm had a lower median and a higher p95. Neither the fixed linear memory size nor the [local workerd RSS measurements](../events/stream.md) establish a consistent isolate memory advantage.

## Method

The [client](client.js) ran on one macOS machine with Node.js 24.18.0. Each variant received one initial request and one warm-up per input before eight rounds of concurrent bursts for each input. The order of the two variants reversed each round. The two runs used the same deployed versions. The [gate](gate.js) rejected unrelated traffic, limited declared upload sizes to 1 MiB, and marked the first authorized request seen by each module instance. The marker can differ from the first invocation to finish. Timed requests include any new instances that appeared after warm-up.

The client checked HTTP status and exact response bodies, including expected 400 responses. It measured latency through reading the last response byte. The [collector](collect.js) joined every request with an invocation log by Worker and Ray ID. All outcomes were successful. The sanitized [four-client](../results/staging-four.json) and [eight-client](../results/staging-eight.json) files contain 960 timed and 24 initial or warm-up calls. To reproduce the nearest-rank tables locally, run the following from the repository root.

```sh
node bench/staging/report.js bench/results/staging-{four,eight,metrics}.json
```

## Run another comparison

1. Follow the [event Worker setup](../../examples/events/README.md). Install the [Cloudflare CLI](https://developers.cloudflare.com/cf/projects/) and use a dedicated testing account or profile. Run `npm run bundle:staging` with cf 1.2.0. This builds both variants and performs two dry runs. It prints a directory under `build/staging/` with random Worker names. The recorded gzip sizes were 13.44 KiB for Hono and 9.02 KiB for Wasm.
2. In a private temporary directory on the machine with Cloudflare access, place only `run.mjs`, `collect.mjs`, `metrics.mjs`, and the two `{hono,wasm}/.cloudflare/output` directories with their relative paths intact. Set `CLOUDFLARE_ACCOUNT_ID` and `PROFILE` to the intended account and named profile. Check `cf auth whoami --profile "$PROFILE"` and `cf workers list --profile "$PROFILE"` before deploying. The commands below create publicly reachable, key-protected Workers and generate real traffic and logs. Normal platform charges may apply.
3. Generate a fresh private key and deploy each build. Keep the two exact Worker names for cleanup. Record the resulting HTTPS origins in a private `endpoints.json` object with keys `hono` and `wasm`. The client only accepts the staging name pattern on workers.dev.

```sh
umask 077
node -e 'require("node:fs").writeFileSync("stage.json", JSON.stringify({STAGE_KEY: crypto.randomUUID()}), {flag:"wx"})'
for variant in hono wasm; do
  (cd "$variant" && cf deploy --profile "$PROFILE" --prebuilt --secrets-file ../stage.json)
done
```

4. Run each client count separately. Wait for ingestion and retry the collector if it reports missing logs. Save each result before starting the next run. Analytics can lag behind Workers Logs. The [metrics script](metrics.js) selects the exact deployed versions using the log records, so it can still distinguish deleted Workers whose names are unavailable in Analytics.

```sh
node run.mjs 4
node collect.mjs "$PROFILE" > four.json
node run.mjs 8
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

5. Even if the experiment fails, delete only the two newly created Workers with `cf workers delete "$NAME" --profile "$PROFILE"` and verify the account list. Keep only sanitized results. Remove the temporary directory including `stage.json`, `samples.json`, and `endpoints.json`. The recorded run used a beta deployment CLI with a v0 manifest adapted from the v1 build. The current procedure uses cf 1.2.0 and v1 throughout. Both recorded deployments were removed.

### Three-way latency comparison

Use `npm run bundle:hybrid` for the [deployed one-report comparison](hybrid.md). This builds both latency modules with the same compiler and checks three gated deployments with `cf deploy --prebuilt --dry-run`. The standalone Rason repository is optional for this comparison. Use the account checks, private directory, and fresh key described above. Transfer the three scripts and the `{hono,akashi,hybrid}/.cloudflare/output` directories. Deploy once per name in `hono akashi hybrid` and record the corresponding origins under exactly those keys in `endpoints.json`.

```sh
node run.mjs 4 --hybrid
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --hybrid
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

Wait for each collection to succeed before continuing. The [client](client.js) uses each of the six variant orders once per input. Each run issues one initial request and six warm-ups per Worker. The timed bursts add 24 and 48 requests per Worker per input at four and eight clients, respectively. Together the runs issue 1,338 requests and upload about 1.09 GiB. The SQL query has a 1,500-row guard. Keep separate experiments in separate queries.

Check the counts and outcomes with `node bench/staging/report.js --hybrid four.json eight.json metrics.json` from the repository root using the sanitized files. The mixed, exponent, and literal batches return the same number of bytes. Use the Ray ID joins for their CPU comparisons. The Analytics summary skips ambiguous response sizes. Remove all three new Workers by exact name, verify the account list against its initial state, and remove the private directory even if a step fails.

### Shared runtime comparison

The [three-workload trial](runtime.md) uses the same Hono router on every Worker. Follow the event Worker setup and use a current local SDK. From the repository root, build the three variants and use the printed directory as `BUILD`. Run the [local check](check.js) against the deployable bundles before creating any Cloudflare resources.

```sh
npm run bundle:runtime
# Set BUILD to the directory printed by the preceding command.
node bench/staging/check.js "$BUILD" --runtime
sha256sum -c bench/results/runtime-stage.sha256
```

The local check starts three loopback workerd processes, verifies that unauthorized traffic returns 404, and checks 57 authorized responses. The hash file describes the binaries used for the published trial.

For a live trial, use the same private directory, named profile, account checks, fresh key, and deployment commands as above. Use `hono standard wasm` as the loop list. Transfer only the three scripts and the `{hono,standard,wasm}/.cloudflare/output` directories. Store each HTTPS origin under its variant name in `endpoints.json`. The six inputs at two concurrency levels produce 1,338 requests and about 677 MiB of uploads. Wait for successful log collection before moving to the next client count.

```sh
node run.mjs 4 --runtime
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --runtime
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

Analytics can arrive after invocation logs. Check that the result covers the end of the second run and repeat the query until the sample count stabilizes. Run `node bench/staging/report.js --runtime four.json eight.json metrics.json` from the repository root. Delete the three temporary Workers by their exact names and verify the original deployment list. Remove the temporary directory, including the private key and identifiers, even if collection fails.

### Split and fused Wasm comparison

Use `npm run bundle:fusion` to build the [paired trial](fusion.md). Save the final directory path as `BUILD`. Run `node bench/staging/check.js "$BUILD" --fusion` to verify 38 responses locally and check that the gate rejects requests without the key. The [hash file](../results/fusion.sha256) covers the three control modules and the single fused module.

For live measurements, follow the account and key procedure above. Transfer only the three scripts and `{split,fused}/.cloudflare/output`. Use `split fused` for the deployment loop and those exact keys in the private endpoints file. Both variants use Hono and BYOB. They share the [six runtime inputs](stats.js) and alternate order for eight rounds per input.

```sh
node run.mjs 4 --fusion
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --fusion
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

Wait for each collector to finish successfully. The pair receives 1,180 requests including initial and warm-up calls. Allow Analytics to stabilize, delete just the two temporary deployments, compare the final Worker list with the original, and remove the private directory. Run `node bench/staging/report.js --fusion four.json eight.json metrics.json` on the sanitized files from the repository root.

### Compare read sizes on one Wasm page

The [batched read trial](handoff.md) keeps the fused Wasm module, Hono routes, input sizes, and response contracts fixed. The three gated Workers use one, two, and four kernel windows per BYOB read.

```sh
npm run bundle:handoff
# Set BUILD to the directory printed by the build.
node bench/staging/check.js "$BUILD" --handoff
sha256sum build/fused-hybrid.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Confirm all four hashes match. The local check should verify 57 authorized responses plus three unrelated requests that return 404. Follow the account verification and private key procedure above. Transfer the three bundled scripts and only the `{single,double,quad}/.cloudflare/output` directories. Use `single double quad` as the deployment loop and the same keys in the private endpoints file.

```sh
node run.mjs 4 --handoff
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --handoff
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

Run the commands separately. Wait for all logs to arrive before advancing to the next client count and allow Analytics to stabilize. Each run rotates through all six orders for each of six fixtures. Expect 453 requests at four clients and 885 at eight. Remove the three temporary Workers by their exact names, verify the original Worker list, and remove the private directory. Use `node bench/staging/report.js --handoff four.json eight.json metrics.json` with the sanitized files.

### Compare adaptive and fixed reads

Use `npm run bundle:adaptive` to build the same fused module with one window, two windows, and an [adaptive reader](../../examples/fused/README.md#adaptive-reads). Follow the [same staging precautions](#run-another-comparison) and check the exact bundles locally before any upload.

```sh
node bench/staging/check.js "$BUILD" --adaptive
sha256sum build/fused-hybrid.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

The hashes should match. The local check also pauses 1, 2, 4, and 8 concurrent uploads below their first read threshold. It verifies that at most two receive a double window and that each upload returns the exact word count. Transfer the three client scripts and only the `{single,double,adaptive}/.cloudflare/output` directories. Use those names in the deployment loop and private endpoints file. Only these gated bundles return `X-Stage-Width`. The fixed variants report their configured width. Adaptive reports its per-request decision, including when it falls back to one window. A missing or invalid header fails the client check.

```sh
node run.mjs 4 --adaptive
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --adaptive
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

Complete each log collection before starting another run. Use the same request counts and cleanup procedure as the fixed-width comparison. Run `node bench/staging/report.js --adaptive four.json eight.json metrics.json` on the sanitized files. The report shows how many timed requests per input used two windows. Client concurrency alone cannot tell how many reads overlapped in one isolate.

For a constrained uplink, append `--paced` to the client command. This adds a 500 ms pause before each timed burst of 1 MiB requests and raises the per-request timeout from 30 to 75 seconds. Every lane in a burst still starts together. The pause is outside the measured request interval. The result records the setting. Compare variants within each run since pacing can affect overlap, connection reuse, and isolate lifetime.

If an interrupted trial falls between successful client runs, collect Analytics separately with `node metrics.mjs "$PROFILE" four.json` and `node metrics.mjs "$PROFILE" eight.json`. Check that each set contains only the matching UTC seconds, then concatenate the two arrays for the report. This excludes any intervening traffic on the same deployment versions.

### Compare SIMD and scalar RGBA on Workers

The [RGBA trial](pixels.md) uses three Hono Workers with four processing windows per BYOB read. The two Wasm variants differ only in the RGBA source. The packed JavaScript control uses the same integer formula. Follow the [fused build prerequisites](../../examples/fused/README.md) and keep Git history containing `d8ddb0f`.

```sh
npm run bundle:pixels
# Set BUILD to the directory printed above.
node bench/staging/check.js "$BUILD" --pixels
sha256sum build/fused{,-scalar}-hybrid.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Check each deployed module against the corresponding build. The loopback check verifies 21 authorized responses and one rejection per Worker. Follow the private directory, profile, account, key, and deployment steps [above](#run-another-comparison) with the names `packed scalar simd`. Transfer only the bundled scripts and those three `.cloudflare/output` directories. The two paced runs issue 450 total requests, including 222 uploads of 1 MiB.

```sh
node run.mjs 4 --pixels --paced
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --pixels --paced
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

Wait for successful collection before starting the next run. Repeat the Analytics query until the sample count stabilizes and timestamps cover the last request. Delete only the three new deployments, check the original Worker list, and remove all private files even if the trial fails. Run `node bench/staging/report.js --pixels four.json eight.json metrics.json` on the sanitized results.

### Compare Fetch dispatch and RGBA readers

The [transport trial](transport.md) compares Hono, direct Fetch, and Hono with an adjusted BYOB reader. Build with the [fused prerequisites](../../examples/fused/README.md).

```sh
npm run bundle:pixels:transport
# Set BUILD to the directory printed above.
node bench/staging/check.js "$BUILD" --transport
sha256sum build/fused-hybrid.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

All four hashes should match. The loopback check verifies rejection without a key, 21 initial checks, and 450 requests using the two client counts. Use the [account and private deployment procedure](#run-another-comparison) with names `hono direct aligned`. Transfer only the client scripts and those three `.cloudflare/output` directories.

```sh
node run.mjs 4 --transport --paced
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --transport --paced
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

Wait for successful log collection after each client run. The two runs issue 450 requests including 222 large uploads. Wait for Analytics to stabilize before removing the three new Workers and private files. Verify the original Worker list. Run `node bench/staging/report.js --transport four.json eight.json metrics.json` on sanitized results.

### Compare bounded body reads

Use the [fused prerequisites](../../examples/fused/README.md) to compare four-window streaming with a [hybrid reader](../bodies.md). The authenticated fixture generator supplies the actual byte count in `X-Stage-Bytes`. This fixture convention is only valid for the controlled client. Keep the gate in place and never use that header as an application limit.

```sh
npm run bundle:bodies
# Set BUILD to the directory printed above.
node bench/staging/check.js "$BUILD" --bodies
sha256sum build/fused-hybrid.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Check for 56 successful responses and three identical hashes. Follow the [private staging procedure](#run-another-comparison) with variant names `stream buffered`. Transfer the client scripts and only those two output directories. In the private directory, run the following commands, waiting for successful log collection before starting the second run.

```sh
node run.mjs 4 --bodies --paced
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --bodies --paced
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

The two runs make 904 requests. Repeat the metrics query until the sample count stabilizes. Remove both temporary deployments and the private directory, and verify the original Worker list. Run `node bench/staging/report.js --bodies four.json eight.json metrics.json` on sanitized files.

### Compare distribution kernels

Use the [distribution example setup](../../examples/distribution/README.md#run-locally). Build three versions of the same two Hono routes and exercise the packaged modules locally.

```sh
npm run bundle:distribution:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --distribution
sha256sum build/fused-{separate,distribution}-hybrid.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Expect 39 verified responses. The two staged Wasm hashes should match their respective local builds. Follow the [private deployment steps](#run-another-comparison) with the three names `hono separate combined`. Transfer only the three prebuilt output directories and the client scripts. Wait for successful log collection after each run.

```sh
node run.mjs 4 --distribution --paced
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --distribution --paced
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

A full comparison issues 894 requests. Repeat the metrics query until the sample count stabilizes. Remove the temporary deployments and private files, verify the original Worker list, and run `node bench/staging/report.js --distribution four.json eight.json metrics.json` on sanitized files.

### Compare grouped statistics

Build the four [group counts](../groups/README.md) into each Worker using the [grouped example setup](../../examples/groups/README.md#run-the-example).

```sh
npm run bundle:groups:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --groups
sha256sum build/groups-{separate,combined}.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Check for 39 verified responses and two matching pairs of hashes. Follow the [private deployment procedure](#run-another-comparison) for `hono separate combined`. Transfer the client scripts and only these three prebuilt output directories. Allow the Workers to become available, then collect logs for each run before starting the next.

```sh
node run.mjs 4 --groups
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --groups
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

A complete run issues 894 requests of 256 KiB each. Repeat the metrics query until samples stabilize. Delete the three temporary Workers and private files and verify the original Worker list. Run `node bench/staging/report.js --groups four.json eight.json metrics.json` on sanitized files.

### Compare grouped output

Follow the [grouped example setup](../../examples/groups/README.md#run-the-example) and build the [four controls](../groups/output.md). This checks all four group counts per Worker.

```sh
npm run bundle:groups:output:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-output
sha256sum build/groups-{combined,output}.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Expect 52 verified local responses. Both `combined` and `packed` should match the combined module hash. The `output` bundle should match the output module hash. Use the [private deployment procedure](#run-another-comparison) with `hono combined packed output` as the four directory names and endpoint keys. Collect the logs for each run before starting the next one.

```sh
node run.mjs 4 --group-output
node collect.mjs "$PROFILE" > four.json
node run.mjs 8 --group-output
node collect.mjs "$PROFILE" > eight.json
node metrics.mjs "$PROFILE" four.json eight.json > metrics.json
```

The two runs issue 808 requests of 256 KiB each. Repeat the metrics query until the sample count stabilizes. Delete all four temporary Workers and private files and verify the original Worker list. Run `node bench/staging/report.js --group-output four.json eight.json metrics.json` on sanitized files.

The reporter requires each Analytics sample to fall in exactly one run. If the client and Analytics times differ slightly, inspect the boundary samples first. An explicit `--clock-skew-ms=N` expands both ends of each run by N milliseconds before rounding the start down to the nearest second. The default is zero and the maximum is 1,000. Samples that match multiple runs still fail. Record any tolerance used with the results.

### Compare grouped buffer reuse

Use two independent builds to compare the same [grouped Workers](../groups/reuse.md) in opposite concurrency orders. Run these commands twice, recording each printed directory as a separate `BUILD`.

```sh
npm run bundle:groups:reuse:stage
node bench/staging/check.js "$BUILD" --group-reuse
sha256sum build/groups-{combined,output}.wasm "$BUILD"/*/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Check 52 responses per build and the held-open bursts of 1, 4, and 8 uploads. Each burst on the warmed local instance should reuse exactly one buffer. The `output` and `reused` Workers share the output module. Verify that corresponding JS and Wasm bundles match across builds.

Use the [private deployment procedure](#run-another-comparison) with `hono combined output reused` as directory names and endpoint keys. Give each build its own private directory, key, deployments, and results. Allow the deployments to become available before starting. Run the following in each directory. Set `ORDER="4 8"` for the first build and `ORDER="8 4"` for the second. Finish measuring the first pair before starting the second.

```sh
for n in $ORDER; do
  node run.mjs "$n" --group-reuse || exit 1
  # Wait for ingestion and retry collection if logs are missing.
  node collect.mjs "$PROFILE" > "$n.json" || exit 1
done
node metrics.mjs "$PROFILE" 4.json 8.json > metrics.json
```

Each order generates 808 requests. Preserve the samples from each run until collection succeeds. Query Analytics separately for each deployment set until samples stabilize. Remove only the temporary Workers and private files, verify the original account list, and run `node bench/staging/report.js --group-reuse 4.json 8.json metrics.json` on each set of sanitized results.

### Measure grouped request stages on one origin

Use the [grouped example setup](../../examples/groups/README.md#run-the-example) and the [stage comparison](../groups/phases.md). The build contains a single key-protected Worker. Its partial reductions are diagnostic endpoints.

```sh
npm run bundle:groups:phases:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-phases
sha256sum build/groups-phases.wasm "$BUILD"/phases/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Verify 19 responses and matching hashes. Use the [private deployment procedure](#run-another-comparison) with just the `phases` directory and endpoint key. Wait for the deployment to become available. Keep the same version and origin throughout. Run the following from the private directory. Each run replaces `samples.json`, so finish log collection before continuing.

```sh
for tag in a4 b8 c8 d4; do
  node run.mjs "${tag#?}" --group-phases || exit 1
  # Wait for ingestion. Retry collection without resending requests if needed.
  node collect.mjs "$PROFILE" > "$tag.json" || exit 1
  if [ "$tag" = b8 ]; then sleep 31; fi
done
node metrics.mjs "$PROFILE" a4.json b8.json c8.json d4.json > metrics.json
```

The gap keeps the earlier eight-client burst outside the next log query's 30-second lookback. The four runs send 892 requests of 256 KiB each. Repeat the Analytics query until results stabilize. Remove the temporary Worker and private files, verify the original account list, and inspect the sanitized runs with `node bench/staging/report.js --group-phases a4.json b8.json c8.json d4.json metrics.json`.

### Compare ordered field matching

Follow the [grouped example setup](../../examples/groups/README.md#run-the-example). This experiment uses the same single-origin schedule as the [request stage comparison](#measure-grouped-request-stages-on-one-origin) with the [paired field layouts](../groups/ordered.md).

```sh
npm run bundle:groups:ordered:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-ordered
sha256sum build/groups-ordered.wasm "$BUILD"/phases/.cloudflare/output/v1/workers/default/bundle/*.wasm
```

Verify 19 responses and matching module hashes. Deploy just the `phases` directory under a fresh key using the [private deployment procedure](#run-another-comparison). Use `phases` as the only endpoint key. After deployment, run the commands below in the private directory. Wait for each collection to succeed before continuing. Each client run replaces `samples.json`.

```sh
for tag in a4 b8 c8 d4; do
  node run.mjs "${tag#?}" --group-ordered || exit 1
  # Retry collection without resending traffic if ingestion is incomplete.
  node collect.mjs "$PROFILE" > "$tag.json" || exit 1
  if [ "$tag" = b8 ]; then sleep 31; fi
done
node metrics.mjs "$PROFILE" a4.json b8.json c8.json d4.json > metrics.json
```

The four runs issue 892 requests. Repeat the Analytics query until samples stabilize. Delete the temporary Worker and private trial directory and verify the original Worker list. Use `node bench/staging/report.js --group-ordered a4.json b8.json c8.json d4.json metrics.json` to inspect sanitized results.

### Compare batched decoding and cumulative bins

Use the [ordered comparison procedure](#compare-ordered-field-matching) with these substitutions for the [three-kernel experiment](../groups/batched.md). Keep the single `phases` endpoint and the same four client runs.

| Ordered comparison | Batched comparison |
| --- | --- |
| `npm run bundle:groups:ordered:stage` | `npm run bundle:groups:batched:stage` |
| `build/groups-ordered.wasm` | `build/groups-batched.wasm` |
| `--group-ordered` for check, run, and report | `--group-batched` for all three commands |

### Compare automatic cumulative thresholds

Follow the [ordered comparison procedure](#compare-ordered-field-matching) for the [threshold study](../groups/prefix.md). Use `npm run bundle:groups:prefix:stage` and compare the staged Wasm against `build/groups-prefix.wasm`. Use `--group-prefix` for check, run, and report. All six cases use one upload and the same `phases` endpoint. Keep all four client runs, verify that the original Worker list is restored, and remove the private directory after collecting the samples.

### Compare independent cumulative Workers

The [isolated comparison](../groups/isolated.md) uses separate JavaScript and Wasm deployments. Build and check the bundles on the development host.

```sh
npm run bundle:groups:isolated:stage
# Set BUILD to the directory printed by the build.
node bench/staging/check.js "$BUILD" --group-isolated
WORKERD_CPUS=4 taskset -c 7 python3 bench/group_isolated.py "$BUILD"
```

The build checks that `jsbins` contains no Wasm module and that `wasmbins` contains exactly the local `build/groups-isolated.wasm`. Expect 26 verified local responses and one unrelated 404 per Worker. The optional last command uses Linux procfs and two available CPUs to measure fresh processes using the local configs written by the check.

For a live trial, follow the [private deployment procedure](#run-another-comparison). Transfer only the three client scripts and `{jsbins,wasmbins}/.cloudflare/output`. Use those two names as endpoint keys. Deploy once with a fresh key, then use the same pair for all four runs. Save each private sample file before attempting collection.

```sh
for tag in a4 b8 c8 d4; do
  node run.mjs "${tag#?}" --group-isolated || exit 1
  cp samples.json "samples-$tag.json"
  sleep 8
  node collect.mjs "$PROFILE" > "$tag.json" || exit 1
  if [ "$tag" = b8 ]; then sleep 31; fi
done
node metrics.mjs "$PROFILE" a4.json b8.json c8.json d4.json > metrics.json
```

If ingestion lags, retry collection for the current `samples.json` without resending requests. Resume with the next tag after successful collection. The four runs issue 808 requests. Repeat the Analytics query until results stabilize and cover the final requests. Check the sanitized outputs with `node bench/staging/report.js --group-isolated a4.json b8.json c8.json d4.json metrics.json`. Remove the two trial Workers and private files, and verify the original Worker list.

### Trace client uploads and connection reuse

Use the [independent Worker procedure](#compare-independent-cumulative-workers) with the same two builds and private endpoints. The [transport study](../groups/upload.md) uses Node.js diagnostics channels for Fetch and Node HTTP client events for the controlled requests. Verify the exact bundles before deployment.

```sh
npm run bundle:groups:isolated:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-isolated --upload-timing
```

Expect 26 ordinary checks and 72 transport checks. For the live trial, use the same account checks, new key, and private deployment steps as above. Use this loop in place of the ordinary client loop.

```sh
for tag in a4 b8 c8 d4; do
  node run.mjs "${tag#?}" --group-isolated --upload-timing || exit 1
  cp samples.json "samples-$tag.json"
  sleep 8
  node collect.mjs "$PROFILE" > "$tag.json" || exit 1
  if [ "$tag" = b8 ]; then sleep 31; fi
done
```

Each 4-client run sends 144 requests and each 8-client run sends 288. Allow about 770 MiB of request bodies across the four runs. If logs are incomplete, retry collection against the same private sample file before continuing with the next tag. The collector removes request identifiers and joins invocation wall times. All four modes use the same response size, so Analytics cannot distinguish them. This study needs only the four joined files. Delete the trial Workers, verify the previous Worker list, and remove the private files.

### Compare wire formats

The [wire study](../groups/wire.md) uses two independent deployments and three prebuilt request bodies. Build and check the exact bundles first.

```sh
npm run bundle:groups:wire:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-wire
node_modules/.bin/esbuild bench/groups/wire-encode.js --bundle --platform=node --format=esm --outfile="$BUILD/encode.mjs"
```

Expect 20 ordinary checks, 84 pooled requests, and eight rejected uploads. Follow the [private deployment procedure](#run-another-comparison) with `jswire` and `wasmwire` as endpoint keys. Transfer their `.cloudflare/output` directories and the run, collect, metrics, and encode scripts. Use one fresh key and the same two deployments throughout. Allow time for startup and verify the account and new Worker names before deployment.

Use the [independent Worker loop](#compare-independent-cumulative-workers) with `--group-wire` in place of `--group-isolated`. Expect 1,008 requests including warm-ups and about 319 MiB of request bodies. Keep each private sample file until its logs join. Retry collection after ingestion delays without repeating the load. Query Analytics until stable, then run the producer benchmark separately on the same client with the same Node.js version.

```sh
node encode.mjs > encode.json
```

Copy the joined a4, b8, c8, d4, metrics, and encode JSON files to a local results directory after reviewing their fields. Run `node bench/groups/wire-report.js "$RESULTS"` from the repository root. Verify every sample and remove the two new Workers and private files. Compare the Worker list against the pretrial inventory.

### Compare compact records

Use the [wire format procedure](#compare-wire-formats) and add `--compact` to the client commands. The same two Worker builds expose the compact and long-duration cases. Run the local checks before deploying.

```sh
npm run bundle:groups:wire:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-wire --compact
node_modules/.bin/esbuild bench/groups/wire-encode.js --bundle --platform=node --format=esm --outfile="$BUILD/encode.mjs"
```

Expect 50 ordinary requests, 160 pooled requests, and 12 rejections. Use the same private deployment procedure, then run the client loop below. The trial sends 1,920 requests totaling about 515 MiB. The 31-second break separates the two Analytics time windows, each with 960 requests. This keeps both queries below the collector's row limit.

```sh
for tag in a4 b8 c8 d4; do
  node run.mjs "${tag#?}" --group-wire --compact || exit 1
  cp samples.json "samples-$tag.json"
  sleep 8
  node collect.mjs "$PROFILE" > "$tag.json" || exit 1
  if [ "$tag" = b8 ]; then sleep 31; fi
done
node metrics.mjs "$PROFILE" a4.json b8.json > metrics0.json
node metrics.mjs "$PROFILE" c8.json d4.json > metrics1.json
node encode.mjs --compact > encode.json
```

As above, resume incomplete log collection without resending requests. Repeat each Analytics query until stable and check that the last requests are represented. Combine the two disjoint arrays with `node -p 'JSON.stringify([...require("./metrics0.json"), ...require("./metrics1.json")])' > metrics.json`. Review and copy only the four joined runs, combined metrics, and producer samples. Verify the results with `node bench/groups/wire-report.js --compact "$RESULTS"`. Delete the two trial Workers and private files and check the Worker inventory. See the [compact results](../groups/compact.md) for the separate local decoder comparison.

### Compare the decoders on one Worker

Use `npm run bundle:groups:lookahead:stage`, then `node bench/staging/check.js "$BUILD" --group-lookahead` with the printed directory. Expect 19 ordinary checks and 84 pooled requests. Follow the private deployment procedure with only `phases` as the endpoint key, its prebuilt output directory, and the run, collect, and metrics scripts.

Use the [independent Worker loop](#compare-independent-cumulative-workers) with `--group-lookahead` in place of `--group-isolated`. Expect 1,008 requests and about 95 MiB of bodies. Keep the pause between the two eight-client runs to avoid overlapping invocation queries. Collect the four joined runs and a single stable metrics file. Review the exported fields and run `node bench/groups/wire-report.js --lookahead "$RESULTS"` locally. Delete the temporary Worker and private files and verify the baseline inventory.

### Compare runtime buffer policies

The [runtime study](../groups/runtime.md) uses four independent Hono Workers. Build the exact bundles and verify response bodies and actual buffer reuse locally. The optional local CPU and RSS experiment requires Linux procfs and two available CPUs.

```sh
npm run bundle:groups:runtime:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-runtime
ROUNDS=8 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_runtime.py "$BUILD"
```

Expect 80 successful local staging checks. The Python driver writes `build/group-runtime-local.json`. For a live trial use the private deployment procedure with `jsrows`, `jscompact`, `wasmbase`, and `wasmpool` as endpoint keys. Transfer only their prebuilt output directories and the run, collect, and metrics scripts.

Follow the [independent Worker loop](#compare-independent-cumulative-workers) with `--group-runtime` in place of `--group-isolated`. Expect 960 requests and about 242 MiB of request bodies. Retry incomplete collection with the saved sample file and wait for stable Analytics. Review the four joined files and metrics before copying them to a local directory. Verify with `node bench/groups/runtime-report.js "$RESULTS"`. Remove the temporary Workers and private files, and verify the pretrial Worker inventory.

### Compare adaptive group pools

Build the four Wasm variants and exercise both upload modes. The [pool study](../groups/pool.md) compares sized reads, one reusable buffer, and adaptive pools capped at four or eight buffers.

```sh
npm run bundle:groups:pool:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-pool
node bench/staging/check.js "$BUILD" --group-pool --paced
ROUNDS=8 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_runtime.py --pool "$BUILD"
```

Each local check verifies 80 ordinary benchmark responses plus two eight-request bursts per reusable policy. The second burst checks the hit count under forced overlap. The optional Linux CPU and RSS trial needs procfs and two available CPUs. It writes `build/group-pool-local.json`. Save a copy before repeating it.

Follow the [private deployment procedure](#run-another-comparison) with `wasmbase`, `wasmpool`, `pool4`, and `pool8` as endpoint keys. Transfer only their prebuilt outputs and the run, collect, and metrics scripts. Check that each new Worker serves the expected response before timing, and allow more than ten seconds between any preflight requests and the first run. The four runs send 1,280 requests with eight clients per burst. The middle two runs pause for 200 ms after the first 16 KiB of each upload.

```sh
for tag in a8 b8 c8 d8; do
  case "$tag" in
    b8|c8) node run.mjs 8 --group-pool --paced || exit 1 ;;
    *) node run.mjs 8 --group-pool || exit 1 ;;
  esac
  cp samples.json "samples-$tag.json"
  sleep 8
  node collect.mjs "$PROFILE" > "$tag.json" || exit 1
  if [ "$tag" = b8 ]; then sleep 31; fi
done
node metrics.mjs "$PROFILE" a8.json b8.json c8.json d8.json > metrics.json
```

Retry missing logs for the saved sample file without repeating the load. Wait for Analytics to stabilize and cover the last burst. Review the four joined runs and metrics before transferring them. Use `node bench/groups/runtime-report.js --pool "$RESULTS"` locally. Delete the temporary Workers and private files and verify the pretrial inventory.

### Compare compact duration histograms

The [histogram study](../groups/histogram.md) holds the input bytes and read policy constant across two Wasm reducers and a compact JS control. A fourth Worker processes the same records as JSONL in JS. The build checks that both Wasm Workers use the same module and that the JS Workers contain no Wasm.

```sh
npm run bundle:groups:histogram:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-histogram
ROUNDS=8 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_runtime.py --histogram "$BUILD"
```

Expect 80 local staging responses. The optional Linux trial uses procfs and two available CPUs. It writes `build/group-histogram-local.json`. Adjust CPU numbers to match your machine.

Use the [private deployment procedure](#run-another-comparison) with `jsrows`, `jscompact`, `wasmpool`, and `histogram`. Transfer only the prebuilt outputs and run, collect, and metrics scripts. Check the two JS routes at `/events`, the lookahead route at `/lookahead`, and the histogram route at `/histogram`. Keep preflight requests more than ten seconds outside the measurement window.

Use the [independent Worker loop](#compare-independent-cumulative-workers) with `--group-histogram` in place of `--group-isolated`. Expect 960 requests and about 242 MiB of request bodies. Retry incomplete log collection with the saved samples. Wait for Analytics to stabilize and cover the final burst. Review the joined runs and metrics, then run `node bench/groups/runtime-report.js --histogram "$RESULTS"` locally. Delete the four temporary Workers and private files. Check the account inventory against the original list.

### Compare JSONL scanners with identical inputs

The [JSONL study](../groups/lines.md) builds four independent Hono Workers. Both Akashi variants use the same Wasm file. Rason uses a separate module with its Direct parser and scratch arena. Set `AKASHI` and `RASON` to the source checkouts described in the [Rason setup](../../examples/rason/README.md#build-and-run-locally).

```sh
npm run bundle:groups:lines:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-lines
ROUNDS=8 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_runtime.py --lines "$BUILD"
```

The check verifies 80 responses, routing, and read buffer reuse. The optional local HTTP trial requires Linux procfs and two available CPUs. It records the two cloud inputs and three additional layouts in `build/group-lines-local.json`. Adjust CPU numbers to match the host.

Follow the [private deployment procedure](#run-another-comparison) with `jsrows`, `ordered`, `simdrows`, and `rasonrows` as endpoint keys. Use the prebuilt outputs and the run, collect, and metrics scripts. All four Workers accept JSONL at `POST /events`. Check each endpoint and leave more than ten seconds between any preflight or aborted warm-up and the first measured run.

Use the [independent Worker loop](#compare-independent-cumulative-workers) with `--group-lines` in place of `--group-isolated`. The four runs issue 960 requests with about 739 MiB of bodies. Wait for collection to succeed before advancing, retrying with the saved samples when needed. Repeat the Analytics query until it covers the final burst and stabilizes. Review the joined runs and metrics before transferring them. Run `node bench/groups/runtime-report.js --lines "$RESULTS"` locally. Delete the four temporary Workers and private files and verify the original Worker inventory.

### Compare generated SIMD with rotating keys

Use an Akashi checkout and the [same private deployment procedure](#run-another-comparison) as the JSONL scanners. The three Wasm Workers select different exports from one module. The four endpoint keys are `jsrows`, `ordered`, `simdrows`, and `generated`.

```sh
npm run bundle:groups:generated:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-generated
ROUNDS=8 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_runtime.py --generated "$BUILD"
```

The local check sends 80 requests. The optional Linux benchmark writes six cases to `build/group-generated-local.json`. Choose available logical CPUs on the host. In the cloud fixtures, `normal` keeps the declared order and `long` rotates all six permutations. The local `rotating` case corresponds to the cloud `long` case. Local `long` keeps the same values in declaration order.

Deploy the four gated prebuilt outputs, verify each `POST /events` route, and keep preflight outside the collection window. Use the [independent Worker loop](#compare-independent-cumulative-workers) with `--group-generated`. Collect all 960 outcomes across the four runs, about 739 MiB of request bodies. Wait for stable Analytics through the last burst. Review the exported data and run `node bench/groups/runtime-report.js --generated "$RESULTS"`. Remove the four temporary Workers and private files and verify the original inventory.

### Randomize grouped reports on one origin

The [shared Worker](../groups/shared.js) serves the four JSONL implementations and four boundary probes from one gated origin. A cell number selects the implementation and the amount of trailing JSON whitespace. This diagnostic deployment shares memory between implementations and cannot measure their separate memory footprints.

```sh
npm run bundle:groups:shared:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-shared
```

The check sends 80 requests through the prebuilt bundle. Use the [private deployment procedure](#run-another-comparison) with the single endpoint key `shared`. Transfer only its prebuilt output and the three client scripts. Verify an authenticated `POST /events?cell=03` using a known row. Leave preflight traffic outside the Analytics query window by waiting more than ten seconds.

Run the following from the private staging directory. The four runs send 1,248 requests totaling about 994 MiB. Each run uses one connection pool per lane and independently randomizes the schedule.

```sh
for run in a4 b8 c8 d4; do
  node run.mjs "${run:1}" --group-shared || exit 1
  cp samples.json "samples-$run.json"
  sleep 10
  until node collect.mjs "$PROFILE" > "$run.tmp" 2> "$run.log"; do
    grep -q "Missing .* invocation logs" "$run.log" || exit 1
    sleep 10
  done
  mv "$run.tmp" "$run.json"
  sleep 31
done
node metrics.mjs "$PROFILE" a4.json b8.json c8.json d4.json > metrics.json
```

Retry collection only for incomplete ingestion. Use the saved samples for that run without replaying requests. The 31-second gap prevents a previous run from consuming part of the 500-event query limit. Repeat the Analytics query until it covers the last burst and stabilizes. Review the joined runs and metrics before transferring them. Keep request identifiers, secrets, and endpoint URLs private. Remove the temporary Worker and private files and verify the original inventory.

Place the four reviewed runs, `metrics.json`, and a local `kernel.json` from the [boundary replay](../groups/shared.md#reproduce) in one directory. Run `node bench/groups/shared-report.js "$RESULTS"`. The report checks every quartet, lane, response size, and run assignment before summarizing the comparison.

### Compare producer formats on one origin

The [format study](../groups/formats.md) includes encoding in the client timer. Use a Node.js version with `process.threadCpuUsage()` on the producer. The recorded cloud client used Node.js 24.18.0.

```sh
npm run bundle:groups:formats:stage
# Use the printed directory for BUILD.
node bench/staging/check.js "$BUILD" --group-formats
ROUNDS=4 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_formats.py "$BUILD"
```

The check starts four producer threads and verifies 80 requests. The optional Linux process benchmark requires procfs. Adjust CPU numbers for the host. It writes `build/group-formats-local.json`.

Follow the [private deployment procedure](#run-another-comparison) for the single endpoint key `formats`. Include `format-lane.mjs` in the private client directory beside `run.mjs`, `collect.mjs`, and `metrics.mjs`. The Worker needs only its prebuilt output. Verify a known JSONL row with an authenticated `POST /events?cell=01` before measuring.

Use the [single-origin loop](#randomize-grouped-reports-on-one-origin) with `--group-formats` in place of `--group-shared`. Expect 1,248 requests with about 542 MiB of uploads. Check the invocation joins, wait for Analytics to stabilize, and remove temporary deployments and private files as above. Copy the local benchmark to `local.json` alongside the four reviewed results and `metrics.json`. Run `node bench/groups/format-report.js "$RESULTS"` to verify and summarize them.

### Measure small batches with the generated SDK

Build the [SDK example](../../examples/groups/README.md#serve-three-input-formats) and test the private staging bundle. Use Node.js with `process.threadCpuUsage()` on the client.

```sh
npm run bundle:groups:sizes:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-sizes
```

The local check verifies 80 requests. Follow the [private deployment procedure](#run-another-comparison) for the single endpoint key `sizes`. Copy the bundled `size-lane.mjs` alongside `run.mjs`, `collect.mjs`, and `metrics.mjs` in the private client directory. Verify a known row with an authenticated `POST /latency?cell=01` and `Content-Type: application/x-ndjson`. Allow at least 31 seconds after preflight or a failed warm-up before starting a fresh series.

Use the [single-origin loop](#randomize-grouped-reports-on-one-origin) with `node run.mjs "${run:1}" --group-sizes`. The four runs send 1,248 requests with about 34 MiB of bodies. Keep the collection gaps and verify all invocation joins. Once Analytics stabilizes, review the four run files and `metrics.json`, remove the temporary Worker and private directory, and verify the inventory. Run `node bench/groups/format-report.js --sizes "$RESULTS"` on the reviewed files. The small-batch comparison only needs those five files.

### Isolate the generated SDK formats

Use the same generated module on three separate Workers and a fourth Worker for Hono JS. All four require the staging key. This comparison raises the staging body and gzip expansion limits to 2 MiB to fit the largest fixture. The default staging gate and SDK keep their 1 MiB limits.

```sh
npm run bundle:groups:large:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --group-large
ROUNDS=4 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_formats.py --large "$BUILD"
```

The build checks that the JavaScript control has no Wasm and compares the other three modules byte for byte with `build/group-sdk/reports.wasm`. The local check verifies 80 requests using the exact prebuilt outputs. The Python measurement needs Linux procfs and separate logical CPUs for the driver and workerd. Adjust the CPU numbers for your machine. Its output is `build/group-large-local.json`.

Use the [private deployment procedure](#run-another-comparison) with the endpoint keys below. Include the bundled `size-lane.mjs` alongside the three client scripts. For preflight, POST one uncached status 200 record with duration 0. Verify that all 16 groups count one record with sum zero. The compact bytes for this row are `c8 00 00 00` in hexadecimal.

| Key | Path | Content-Type |
| --- | --- | --- |
| jsrows | `/latency?cell=00` | `application/x-ndjson` |
| jsonl | `/latency?cell=01` | `application/x-ndjson` |
| gzip | `/latency?cell=02` | `application/gzip` |
| compact | `/latency?cell=03` | `application/vnd.rattle.compact.v1; schema=latency` |

Wait at least 31 seconds after preflight. Follow the [four-run collection loop](#randomize-grouped-reports-on-one-origin) using `node run.mjs "${run:1}" --group-large`. Each producer warms a connection to each origin. The four runs send 1,248 requests with about 477 MiB of upload bodies. Check every invocation join, verify that Analytics has stabilized through the last request, and review the exported data. Remove the temporary deployments and private files, then compare the final Worker inventory with the baseline.

Put the reviewed run files and `metrics.json` in one directory and copy the Linux measurements there as `local.json`. Run `node bench/groups/format-report.js --large "$RESULTS"`. Add `--local` to check just the Linux results.

### Compare three edge operations

Build the [edge Worker](../../examples/edge/README.md) and four independent controls. Use the same prerequisites as the [isolated SDK study](#isolate-the-generated-sdk-formats).

```sh
npm run bundle:edge:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --edge
ROUNDS=4 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_formats.py --edge "$BUILD"
```

The local check sends 80 requests. The Python replay uses 128 fresh workerd processes and saves `build/group-edge-local.json`. Choose available CPUs on the host.

Use the [private deployment procedure](#run-another-comparison) with four endpoint keys in cell order, `jsplain`, `wasmplain`, `jspacked`, and `wasmpacked`. Transfer the bundled `edge-lane.mjs` alongside the three client scripts. For preflight, send an authenticated POST to `/gateway/12345?cell=00`, substituting 01, 02, and 03 for the other Workers. The first two accept `application/json` with `{"priority":true,"region":3,"units":10}`. The last two accept `application/vnd.rattle.compact.v1; schema=gateway` with the four hexadecimal bytes `03 00 15 00`. Expect shard 57 and cost 20.

Wait at least 31 seconds after preflight. Use the [four-run collection loop](#randomize-grouped-reports-on-one-origin) with `node run.mjs "${run:1}" --edge`. The runs send 1,248 requests with about 109 MiB of inputs. Check all invocation joins and wait for stable Analytics through the final burst. Review the data, delete the temporary Workers and private files, and verify the original inventory. Copy the local replay to `local.json` alongside the reviewed runs and `metrics.json`. Run `node bench/groups/format-report.js --edge "$RESULTS"`.

### Compare the edge implementations on identical JSON

Build the [optimized edge example](../../examples/edge/README.md#try-the-simd-and-fused-worker). The four controls are Hono JS, the original Wasm implementation, SIMD with the original response path, and SIMD with the fused adapter and Wasm output.

```sh
npm run bundle:edge:fast:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --edge-fast
ROUNDS=4 WORKERD_CPUS=4 taskset -c 7 python3 bench/group_formats.py --edge-fast "$BUILD"
taskset -c 5 node bench/edge/kernel.js
```

The local HTTP replay writes `build/group-edge-fast-local.json`. The last command measures thread CPU for ordered, reversed, and rotating events without HTTP. Choose logical CPUs available on the Linux host. The kernel replay needs a Node.js version with `process.threadCpuUsage()`.

Follow the [edge deployment procedure](#compare-three-edge-operations) with the endpoint keys `jsplain`, `wasmplain`, `wasmvector`, and `wasmfused` in cell order. Use the same JSON preflight and `application/json` for **all four** origins. Copy the bundled `edge-lane.mjs` with the client scripts. After the preflight gap, run `node run.mjs "${run:1}" --edge-fast` in the four-run loop. No compact inputs are used. Total request bytes are about 196 MiB.

Check all invocation joins, wait for Analytics to stabilize, and review the exports. Remove the temporary Workers and private files and verify the original inventory. Copy the Linux results as `local.json` alongside the reviewed client and Analytics files. Run `node bench/groups/format-report.js --edge-fast "$RESULTS"`.

### Rotate four edge implementations on one origin

This [comparison](../edge/shared.md) keeps the analytics input length fixed and varies the order of the three fields. Each producer uses one connection to the same origin. The client rotates Hono JS, scalar Wasm, SIMD, and fused SIMD through each group of four lanes. All three Wasm instances use the same compiled module.

```sh
npm run bundle:edge:shared:stage
# Set BUILD to the printed directory.
node bench/staging/check.js "$BUILD" --edge-shared
```

The check verifies 80 responses in local workerd. Follow the [private deployment procedure](#run-another-comparison) with one endpoint key, `edgepool`. Transfer its prebuilt output and `edge-lane.mjs`, `run.mjs`, `collect.mjs`, and `metrics.mjs`. Use the [gateway preflight](#compare-three-edge-operations) with the JSON body and media type for all four cells on that origin. Wait at least 31 seconds after preflight.

Use the [four-run collection loop](#randomize-grouped-reports-on-one-origin) with `node run.mjs "${run:1}" --edge-shared`. Expect 1,248 requests and about 369 MiB of request bodies. Verify every invocation join, wait for stable Analytics through the final burst, and review the exports. Check the four client files and `metrics.json` with `node bench/groups/format-report.js --edge-shared "$RESULTS"`. Delete the temporary Worker and private files and verify the original inventory.

### Compare fused window sizes locally

Use two builds of the same revision. The second enables four-window batches only for the fused JSONL analytics path. Both use the original 128,768-byte maximum read size in workerd. Each build prints a directory path.

```sh
npm run build:edge:fast
node bench/staging/build.js --edge-fast
# Set SINGLE to the first directory.
node bench/staging/check.js "$SINGLE" --edge-fast
node bench/staging/build.js --edge-fast --batch
# Set BATCH to the second directory.
node bench/staging/check.js "$BATCH" --edge-fast
ROUNDS=8 WORKERD_CPUS=4 taskset -c 7 python3 bench/edge_windows.py "$SINGLE" "$BATCH"
taskset -c 5 node bench/edge/kernel.js
```

Choose logical CPUs available on the Linux host. The replay checks the Wasm binaries for equality and saves `build/group-edge-windows.json`. The kernel command prints a separate Node.js thread CPU comparison. Run `node bench/edge/local-report.js` to validate and summarize the checked-in measurements.
