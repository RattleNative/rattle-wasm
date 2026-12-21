# Compile-time JSON Lines reports

Declare a filter and an unsigned sum in Rattle. The [event_schema! macro](../events/schema.rt) generates two exports for each rule. The [Worker](worker.js) selects an export pair by route before reading the upload. All three rules share one Wasm instance and one 64 KiB page.

| POST endpoint | Match the first root field | Sum the first root field | Declaration |
| --- | --- | --- | --- |
| `/events` | `ok` is true | `value` | [events.rt](../events/events.rt) |
| `/cache/misses` | `cached` is false | `response_bytes` | [misses.rt](misses.rt) |
| `/http/errors` | `status` is 500 through 599 inclusive | `duration_ms` | [errors.rt](errors.rt) |

The [field endpoint](../events/README.md#api-contract) remains available. All reports return `records`, `matched`, and `sum` with the same streaming and overflow behavior as `/events`.

## Run locally

Follow the [event Worker setup](../events/README.md#run-locally). Run these commands from the repository root.

```sh
npm run test:events
npm run bundle:reports
npm run dev:reports
```

The bundle command only performs a dry run. From another terminal, send some JSON Lines.

```sh
printf '%s\n' '{"cached":false,"response_bytes":1500}' '{"cached":true,"response_bytes":200}' |
  curl -sS --data-binary @- http://localhost:8787/cache/misses

printf '%s\n' '{"status":500,"duration_ms":17}' '{"duration_ms":25,"status":599}' '{"status":600,"duration_ms":100}' |
  curl -sS --data-binary @- http://localhost:8787/http/errors
```

The first request returns `{"records":2,"matched":1,"sum":1500}`. The second returns `{"records":3,"matched":2,"sum":42}`.

## Add a report

Create `examples/reports/orders.rt` with a single declaration.

```rust
#![dialect(Rattle)]

crate::event_schema!(b"paid" == true, sum b"total_cents");
```

Add `"/orders/paid": "orders"` to the object passed to `createWorker` in [worker.js](worker.js). Rebuild with `npm run build:reports`. The build includes every `.rt` file in this directory. Each filename stem becomes a module name. Choose a lowercase Rattle identifier starting with a letter, using only lowercase ASCII letters, digits, and underscores. Avoid names already used by Akashi and the support modules.

To compile selected declarations outside this directory, pass their paths explicitly.

```sh
bash tools/json.sh --schemas build/custom.wasm examples/reports/misses.rt examples/reports/errors.rt
```

The build always includes the original event exports. The [binding](../events/binding.js) exposes `bindEvents(module).schema("misses")` for direct calls. A missing export or a route that would replace `/events` or `/field` fails at Worker initialization. The `--schemas-generic` and `--schemas-raw` modes accept the same arguments and produce the control and unoptimized test modules.

## Supported rules

- Use `b"key" == true`, `b"key" == false`, or `b"key" in 500..=599`. A numeric range must be ordered and fit in u32. Use unsuffixed decimal bounds.
- Both names must be nonempty, distinct printable ASCII byte strings without double quotes or backslashes. Names refer to literal root fields. Their JSON input spelling may include Unicode escapes. A dot has no path semantics.
- Both numeric filters and sums require canonical unsigned integer tokens in the u32 range. A decimal, exponent, negative sign, or quoted number disqualifies the row. A duplicate field cannot repair an invalid first value.
- The macro supports one predicate and one sum per module. It uses Rattle macro expansion, constant evaluation, and generic specialization during the existing Akashi build. It requires the shared scanner and event support files in this repository.

The frontend computes a minimum row length, key masks, and the first eight bytes of each quoted key and colon. Longer names also require an exact suffix check. A short final member can fall back to the general scanner. Any potentially matching record must pass validation through the final byte. Both scanners apply the same rule to decoded keys. A line over 32,456 bytes cancels the upload and returns 413 even if its filter would fail.

See the [differential and workerd tests](../../test/reports.test.js) and [paired benchmarks](../../bench/events/reports.md).
