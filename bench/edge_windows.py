"""Replay the same JSONL with one or four input windows per fused call."""
import argparse
import base64
import json
from pathlib import Path
import statistics
import subprocess as sp

from boundary import WARMUP
from group_reuse import REQUESTS, measure
from run import BIN, OUT, ROOT, ROUNDS, WORKERD_CPUS


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("single", type=Path, help="Checked --edge-fast build")
    parser.add_argument("batch", type=Path, help="Checked --edge-fast --batch build")
    args = parser.parse_args()
    if ROUNDS <= 0 or ROUNDS % 2:
        raise ValueError("Use a positive even number of rounds")
    workers = {"single": args.single / "wasmfused", "batch": args.batch / "wasmfused"}
    modules = []
    for name, path in workers.items():
        if ("{ batch: true }" in (path / "worker.js").read_text()) != (name == "batch"):
            raise ValueError(f"Incorrect build for {name}")
        bundle = path / ".cloudflare/output/v1/workers/default/bundle"
        module, = bundle.glob("*.wasm")
        modules.append(module.read_bytes())
    if modules[0] != modules[1]:
        raise ValueError("Use identical Wasm modules for both builds")
    source = """
import { edgeInputs, serialize } from "./bench/edge/inputs.js";
const fixtures = edgeInputs(true, true).filter(f => !f.warm && f.name === "analytics" && f.arm === "wasmfused");
console.log(JSON.stringify(fixtures.map(f => ({
  population: f.population, path: f.path + "?cell=" + f.label, type: f.type,
  answer: f.expected, body: Buffer.from(serialize(f.rows, f.name)).toString("base64"),
}))));
"""
    cases = []
    for f in json.loads(sp.check_output(["node", "--input-type=module", "-e", source], cwd=ROOT)):
        body = base64.b64decode(f["body"])
        for clients in (1, 8):
            runs = {name: [] for name in workers}
            for r in range(ROUNDS):
                for name in (reversed(workers) if r % 2 else workers):
                    run = measure(workers[name] / "local.capnp", clients, f["path"], body,
                                  f["answer"].encode(), False, staged=True, content_type=f["type"])
                    runs[name].append(run)
            cases.append(dict(population=f["population"], clients=clients, bytes=len(body), runs=runs))
            for name, batch in runs.items():
                cpu = statistics.median(r["main_cpu_us"] for r in batch)
                rss = statistics.median(r["peak_kib"] for r in batch) / 1024
                print(f'{f["population"]} {clients} {name} {cpu:.1f} us {rss:.2f} MiB', flush=True)
    data = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                workerd_cpus=WORKERD_CPUS, rounds=ROUNDS, warmup=WARMUP, requests=REQUESTS, cases=cases)
    (OUT / "group-edge-windows.json").write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main()
