import { mkdirSync, writeFileSync } from "node:fs";
import { ranges, sizes } from "./limits.js";

mkdirSync("build/groups", { recursive: true });
for (const n of sizes) {
  const rules = ranges(n).map(([lo, hi]) => lo + "..=" + hi);
  const schema = suffix => `#![dialect(Rattle)]

crate::event_schema!(b"cached" == false && b"status" in 200..=299, stats b"duration_ms" by [
    ${rules.join(", ")},
]${suffix});
`;
  writeFileSync("build/groups/g" + n + ".rt", schema(""));
  const control = "build/groups/direct" + n;
  mkdirSync(control, { recursive: true });
  writeFileSync(control + "/ordered.rt", schema(", ordered, @direct"));
  writeFileSync("build/groups/auto" + n + ".rt", schema(", ordered"));
  writeFileSync("build/groups/direct" + n + ".rt", schema(", ordered, @direct"));
  if (n === 16) writeFileSync("build/groups/generated.rt", schema(", simd"));
  if (n === 16) writeFileSync("build/groups/ordered.rt", schema(", ordered"));
}
