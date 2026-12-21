import { execFileSync } from "node:child_process";
import { buildSync } from "esbuild";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const id = randomBytes(6).toString("hex");
const root = resolve("build/staging", id);
const { compatibility_date } = JSON.parse(readFileSync("examples/events/wrangler.jsonc"));
const { wrangler } = JSON.parse(readFileSync("package.json")).devDependencies;

const entries = process.argv.includes("--stats")
  ? [["hono", "bench/events/hono-stats.js"], ["wasm", "examples/reports/worker.js"]]
  : [["hono", "bench/events/hono.js"], ["wasm", "examples/events/worker.js"]];

for (const [variant, entry] of entries) {
  const dir = resolve(root, variant);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, "package.json"), JSON.stringify({ type: "module", devDependencies: { wrangler } }));
  symlinkSync(resolve("node_modules"), resolve(dir, "node_modules"), "dir");
  writeFileSync(resolve(dir, "worker.js"), `
    import { gate } from "../../../../bench/staging/gate.js";
    import worker from "../../../../${entry}";
    export default gate(worker);
  `);
  writeFileSync(resolve(dir, "cloudflare.config.ts"), `
    import * as entrypoint from "./worker.js" with { type: "cf-worker" };
    export default { worker: {
      entrypoint, name: "rattle-stage-${id}-${variant}", compatibilityDate: "${compatibility_date}",
      workersDev: true, previewUrls: false, observability: { enabled: true },
    }};
  `);
  execFileSync("cf", ["build"], { cwd: dir, stdio: "inherit" });
  // Transfer only the deployable modules, without source maps or local paths.
  const output = resolve(dir, ".cloudflare/output/v1/workers/default");
  const config = resolve(output, "worker.config.json");
  const worker = JSON.parse(readFileSync(config));
  for (const [file, data] of Object.entries(worker.manifest.modules)) {
    if (data.type === "sourcemap") {
      unlinkSync(resolve(output, "bundle", file));
      delete worker.manifest.modules[file];
    }
  }
  writeFileSync(config, JSON.stringify(worker));
  execFileSync("cf", ["deploy", "--prebuilt", "--dry-run"], { cwd: dir, stdio: "inherit" });
}
for (const file of ["run", "collect", "metrics"]) {
  buildSync({
    entryPoints: [`bench/staging/${file}.js`],
    bundle: true, platform: "node", format: "esm", outfile: resolve(root, file + ".mjs"),
  });
}
console.log(root);
