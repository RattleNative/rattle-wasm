"""Compare one or two Wasm scans with a one-pass JavaScript baseline."""
import hashlib
import json
import os
import statistics
import subprocess as sp

from boundary import WARMUP, measure
from handoff import load_inputs
from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config


def main():
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    names = ["hono", "separate", "combined"]
    configs = {name: config(name, "distribution") for name in names}
    inputs = load_inputs("""
import { distributions } from "./bench/distribution/fixtures.js";
console.log(JSON.stringify(distributions()));
""")
    cases = []
    for label, route, body, expected in inputs:
        requests = 512 if len(body) == 16384 else 64
        runs = {name: [] for name in names}
        for _ in range(ROUNDS):
            for name in names:
                runs[name].append(measure(configs[name], body, expected, requests, route))
            names.append(names.pop(0))
        cases.append(dict(label=label, size=len(body), requests=requests, runs=runs))
        print(label, {n: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                      for n, samples in runs.items()}, flush=True)
    modules = {}
    for name in ("distribution", "separate"):
        binary = (OUT / f"fused-{name}-hybrid.wasm").read_bytes()
        modules[name] = dict(size=len(binary), sha256=hashlib.sha256(binary).hexdigest())
    result = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                  workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                  modules=modules, warmup=WARMUP, rounds=ROUNDS, cases=cases)
    (OUT / "distribution.json").write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
