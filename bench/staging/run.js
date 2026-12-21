import { variants } from "./variants.js";
import { selectInputs } from "./stats.js";
import { readFileSync, writeFileSync } from "node:fs";
import { measure } from "./client.js";

const { STAGE_KEY } = JSON.parse(readFileSync("stage.json"));
const endpoints = JSON.parse(readFileSync("endpoints.json"));
if (!STAGE_KEY) throw new Error("Missing staging key");
for (const variant of variants(endpoints)) {
  const url = new URL(endpoints[variant]);
  if (url.protocol !== "https:" || !new RegExp("^rattle-stage-[a-f0-9]{12}-" + variant + "\\.[a-z0-9-]+\\.workers\\.dev$").test(url.hostname)) {
    throw new Error("Expected a dedicated staging endpoint");
  }
}
const clients = Number(process.argv[2] ?? 4);
if (![4, 8].includes(clients)) throw new Error("Choose 4 or 8 concurrent requests");
if (Object.hasOwn(endpoints, "before") !== process.argv.includes("--buffers")) {
  throw new Error("Use --buffers only with the before and wasm deployment pair");
}
const fixtures = selectInputs(process.argv);
const result = await measure(endpoints, STAGE_KEY, { clients, fixtures });
writeFileSync("samples.json", JSON.stringify(result));
console.log("Samples", result.samples.length, "failed", result.samples.filter(s => !s.ok).length);
if (result.samples.some(s => !s.ok)) process.exitCode = 1;
