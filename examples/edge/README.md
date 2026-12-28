# Edge operations with JSON and compact inputs

This Hono Worker runs three Rattle operations from one import-free Wasm module. Hono matches the path and parses the tenant parameter. Rattle validates the selected fields and computes each result. The adapter merges windows and renders JSON. The example returns routing decisions and transformed events locally. It does not forward traffic, authenticate senders, or persist data.

See the [Cloudflare CPU, memory, and latency comparison](../../bench/edge/README.md) for the costs of using each format with JavaScript and Wasm.

## Run locally

Follow the [event setup](../events/README.md#run-locally) for Akashi and the compiler SDK. From the repository root, build and test the example and start the local Worker.

```sh
npm run test:edge
npm run bundle:edge
npx wrangler dev --local --config examples/edge/wrangler.jsonc
```

### API gateway

Send one single-line JSON object to `POST /gateway/:tenant`. The tenant is a decimal integer from 1 through 999999 with no leading zeros. Region is 0–7 and units is 1–10,000. The [routing rule](gateway.rt) selects one of 16 shards in each region using the tenant number. Priority requests cost twice as many quota units.

```sh
curl -fsS -H 'Content-Type: application/json' --data-binary '{"priority":true,"region":3,"units":750}' http://localhost:8787/gateway/12345
# {"tenant":12345,"shard":57,"cost":1500}
```

### Webhook ingestion

Send up to 64 payment notifications to `POST /webhook`. The [projection](webhook.rt) keeps paid USD events with numeric currency code 840 and returns 98% of each amount in cents, rounded down in input order.

```sh
printf '%s\n' '{"paid":true,"currency":840,"cents":101}' '{"paid":false,"currency":840,"cents":100}' |
  curl -fsS -H 'Content-Type: application/x-ndjson' --data-binary @- http://localhost:8787/webhook
# {"records":2,"net_cents":[98]}
```

### Edge analytics

Send cache events to `POST /analytics`. The [aggregation](analytics.rt) returns the request count, hit count, total bytes, and bytes served on hits for each region from 0 through 7. Empty regions have zero totals.

```sh
printf '%s\n' '{"hit":true,"region":2,"bytes":16384}' '{"hit":false,"region":2,"bytes":100}' |
  curl -fsS -H 'Content-Type: application/x-ndjson' --data-binary @- http://localhost:8787/analytics
```

Region 2 has two requests, one hit, 16,484 total bytes, and 16,384 saved bytes.

## Generate compact requests

`npm run build:edge` creates `build/edge/worker.wasm`, a TypeScript producer, JavaScript, and type declarations. Each operation supplies the three names in its [Rattle declaration](records.rt). The [compact v1 layout](../groups/README.md#wire-contract-and-limits) stores each record in four or eight bytes. Use the generated view and exact media type for the matching route.

```ts
import { producers } from "./build/edge/worker.js";

const client = producers.analytics;
const response = await fetch(new URL(client.path, "http://localhost:8787"), {
  method: "POST",
  headers: { "Content-Type": client.contentType },
  body: client.encode([{ hit: true, region: 2, bytes: 16384 }]),
});
if (!response.ok) throw new Error(`HTTP ${response.status}`);
console.log(await response.json());
```

Append the tenant number to the gateway path, for example `producers.gateway.path + "/12345"`. The producer validates a Boolean, a u16 code, and a u32 measurement. The Worker checks operation-specific bounds.

## Limits

- Send the exact Content-Type shown above with an uncompressed body. The two batch endpoints accept JSON Lines with an optional final LF or a stream of compact frames. An empty batch is valid.
- Every selected JSON field must occur exactly once. Unrelated fields are ignored after validation. The [decoder](records.rt) first tries the declared order and falls back to the Akashi scanner for other layouts. Use canonical unsigned decimal integer tokens. Duplicate selected fields, blank rows, invalid frames, out-of-range inputs, and wrong record counts return 400 and discard the whole report.
- The [routes](routes.js) enforce 1 MiB of input per request and 32,191 bytes before LF. Size violations return 413. Unsupported media types return 415. No asynchronous call holds a view of Wasm scratch memory. The [binding](wasm.js) merges the results into request-local totals before reading another window.
- The tenant and payment examples use illustrative business rules. Add authentication and your application policy before exposing them publicly.

## Try the SIMD and fused Worker

Use the same requests and producers above. Both opt-in entry points accept both formats on every route. The original entry point stays available.

To try SIMD analytics with the original JavaScript merge and JSON response, use the vector entry point.

```sh
npm run bundle:edge:vector
npx wrangler dev --local --config examples/edge/wrangler.vector.jsonc
```

To also merge counters and serialize the response inside Wasm, use the fused entry point.

```sh
npm run test:edge
npm run bundle:edge:fast
npx wrangler dev --local --config examples/edge/wrangler.fast.jsonc
```

The [analytics reducer](fast/analytics.rt) recognizes the exact prefix of a single-line object in `hit`, `region`, `bytes` order. It compares 32 bytes at a time, validates the region digit separately, and checks the unsigned measurement, closing brace, and LF. On a prefix mismatch with at least 48 bytes available, it checks one field at a time with 16-byte comparisons. All six permutations of the three keys are supported. Duplicate fields, extra whitespace, escaped keys, and short tails go to the original checked parser starting at the current row. A final row without LF is valid. The gateway and webhook keep their original row decoders. The [same-origin comparison](../../bench/edge/shared.md) covers field order, small requests, and the cost of larger windows.

The [fused adapter](fast/binding.js) makes one synchronous Wasm call for an upload shorter than 32,192 bytes. It needs no request-local counter array for that case. Larger streams are bounded by the same input and row limits as the original. Each complete window consumes only whole records. A final call handles the tail, including an empty tail at an exact boundary. Only multi-window requests save counters between reads. One cleared 528-byte array can be reused after a request finishes.

[Execution and JSON output](fast/execute.rt) share the default 64 KiB page. The upper half starts with 66 unsigned 64-bit words and 48 bytes of arguments, followed by the input window. The operation consumes the bytes before reusing them for output. The returned response owns its bytes, so later requests can reuse the page. No shared scratch is held across an asynchronous read.

To try larger windows, pass `{ batch: true }` as the second argument to `fusedWorker` in [the entry point](fast/worker.js). This reserves 192 KiB of Wasm linear memory for the lifetime of the instance. JSONL analytics can process up to 128,768 bytes per call. Gateway, webhook, and compact inputs retain the original window size. The reader still enforces the 1 MiB upload limit and requires an LF within each 32,192 bytes of a full line. A shorter final line may omit LF. The [local replay](../../bench/edge/shared.md#larger-windows-in-workerd) found limited CPU savings for the extra memory.
