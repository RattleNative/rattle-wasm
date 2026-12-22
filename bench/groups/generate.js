import { mkdirSync, writeFileSync } from "node:fs";
import { ranges, sizes } from "./limits.js";

mkdirSync("build/groups", { recursive: true });
for (const n of sizes) {
  const rules = ranges(n).map(([lo, hi]) => lo + "..=" + hi);
  writeFileSync("build/groups/g" + n + ".rt", `#![dialect(Rattle)]

crate::event_schema!(b"cached" == false && b"status" in 200..=299, stats b"duration_ms" by [
    ${rules.join(", ")},
]);
`);
}
