import { selectedVariants, variants } from "./variants.js";
import { selectInputs } from "./stats.js";
import { readFileSync, writeFileSync } from "node:fs";
import { measureFormats } from "./formats.js";
import { measureShared } from "./shared.js";
import { measureUpload } from "./upload.js";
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
if (variants(endpoints).join() !== selectedVariants(process.argv).join()) {
  throw new Error("Staging deployment does not match the selected benchmark");
}
const fixtures = endpoints.edgepool || endpoints.jsplain || endpoints.compact || endpoints.sizes || endpoints.formats || endpoints.shared ? undefined : selectInputs(process.argv);
const uploads = ["--upload-timing", "--group-wire", "--group-lookahead", "--group-runtime", "--group-pool", "--group-histogram", "--group-lines", "--group-generated"];
const driver = endpoints.edgepool || endpoints.jsplain || endpoints.compact || endpoints.sizes || endpoints.formats ? measureFormats : endpoints.shared ? measureShared : uploads.some(flag => process.argv.includes(flag)) ? measureUpload : measure;
const result = await driver(endpoints, STAGE_KEY, { clients, fixtures, paced: process.argv.includes("--paced") });
writeFileSync("samples.json", JSON.stringify(result));
console.log("Samples", result.samples.length, "failed", result.samples.filter(s => !s.ok).length);
if (result.samples.some(s => !s.ok)) process.exitCode = 1;
