import { producers } from "../build/group-sdk/reports.js";

const latency = [{ cached: false, status: 200, duration_ms: 42 }] as const;
const body: BodyInit = producers.latency.encode(latency);
producers.quality.encodeInto([{ ready: true, grade: 17, size: 24 }], new Uint8Array(8));
// @ts-expect-error The two reports have distinct field names.
producers.quality.encode(latency);
// @ts-expect-error Boolean fields do not accept integers.
producers.latency.encode([{ cached: 0, status: 204, duration_ms: 1 }]);
// @ts-expect-error Both numeric fields are required.
producers.quality.encode([{ ready: true, grade: 50 }]);
