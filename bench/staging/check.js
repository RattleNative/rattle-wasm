// Exercise the exact deployable JS and Wasm in local workerd before uploading.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { measure } from "./client.js";
import { selectInputs } from "./stats.js";
import { selectedVariants } from "./variants.js";

const root = resolve(process.argv[2]);
const workers = [];
const endpoints = {};
try {
  for (const name of selectedVariants(process.argv)) {
    const dir = resolve(root, name);
    const bundle = ".cloudflare/output/v1/workers/default/bundle";
    const modules = ['(name = "worker.js", esModule = embed "' + bundle + '/worker.js")'];
    for (const file of readdirSync(resolve(dir, bundle))) {
      if (/^[a-zA-Z0-9_.-]+\.wasm$/.test(file)) {
        modules.push(`(name = "${file}", wasm = embed "${bundle}/${file}")`);
      }
    }
    const config = resolve(dir, "local.capnp");
    writeFileSync(config, `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "app", worker = (
    compatibilityDate = "2026-12-01",
    bindings = [(name = "STAGE_KEY", text = "local")],
    modules = [${modules.join(", ")}]
  ))],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "app")]
);`);
    const proc = spawn("node_modules/.bin/workerd", ["serve", "--control-fd=1", config],
      { stdio: ["ignore", "pipe", "inherit"] });
    workers.push(proc);
    const lines = createInterface({ input: proc.stdout });
    const { value } = await lines[Symbol.asyncIterator]().next();
    lines.close();
    endpoints[name] = "http://127.0.0.1:" + JSON.parse(value).port;
    assert.equal((await fetch(endpoints[name])).status, 404);
  }
  const { samples } = await measure(endpoints, "local", { fixtures: selectInputs(process.argv), clients: 2, rounds: 1 });
  assert.ok(samples.every(s => s.ok && s.first === (s.phase === "initial")));
  console.log(samples.length, "verified local staging responses");
} finally {
  await Promise.all(workers.map(proc => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    const exit = once(proc, "exit");
    proc.kill();
    return exit;
  }));
}
