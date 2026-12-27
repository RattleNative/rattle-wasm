"""Compare staged read policies on a single isolate with forced overlap."""
import argparse
import base64
import json
import os
from pathlib import Path
import statistics
import subprocess as sp

from boundary import WARMUP
from group_reuse import REQUESTS, measure
from run import BIN, OUT, ROOT, ROUNDS, WORKERD_CPUS


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="Runtime staging directory after check.js")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--histogram", action="store_true", help="Compare compact Wasm reducers with two JS controls")
    modes.add_argument("--pool", action="store_true", help="Compare four Wasm buffer policies")
    args = parser.parse_args()
    root = args.build
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    fixtures = json.loads(sp.check_output(["node", "--input-type=module", "-e", """
import { runtimeInputs } from "./bench/groups/runtime-inputs.js";
const inputs = runtimeInputs().filter(f => !f.label.endsWith("-warm"));
console.log(JSON.stringify(inputs.map(f => ({
  label: f.label, answer: f.expected,
  json: f.json.body.toString("base64"), compact: f.wasm.body.toString("base64"),
}))));
"""], cwd=ROOT))
    names = (["jsrows", "jscompact", "wasmpool", "histogram"] if args.histogram else
             ["wasmbase", "wasmpool", "pool4", "pool8"] if args.pool else
             ["jsrows", "jscompact", "wasmbase", "wasmpool"])
    cases = []
    for fixture in fixtures:
        bodies = [base64.b64decode(fixture[key]) for key in ("json", "compact")]
        for clients in ([1, 2, 4, 8] if args.pool else [1, 8]):
            runs = {name: [] for name in names}
            for r in range(ROUNDS):
                for i in [0, 1, 3, 2]:
                    name = names[(i + r) % 4]
                    route = "/events" if name.startswith("js") else "/histogram" if name == "histogram" else "/lookahead"
                    body = bodies[0] if name == "jsrows" else bodies[1]
                    run = measure(root / name / "local.capnp", clients, route, body,
                                  fixture["answer"].encode(), True, staged=True)
                    runs[name].append(run)
            cases.append(dict(label=fixture["label"], clients=clients, runs=runs))
            for name, group in runs.items():
                print(fixture["label"], clients, name,
                      statistics.median(r["main_cpu_us"] for r in group),
                      statistics.median(r["peak_kib"] for r in group),
                      sum(r["hits"] for r in group), flush=True)
    data = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                rounds=ROUNDS, warmup=WARMUP, requests=REQUESTS, cases=cases)
    study = "histogram" if args.histogram else "pool" if args.pool else "runtime"
    path = f"group-{study}-local.json"
    (OUT / path).write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main()
