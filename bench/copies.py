"""Measure extra JS-to-Wasm writes on otherwise identical loopback requests."""
import hashlib
import json
import os
import statistics
import subprocess as sp

from boundary import WARMUP, measure
from handoff import load_inputs
from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config


def worker(extra):
    name = f"copies-{extra}"
    directory = OUT / "handoff"
    directory.mkdir(exist_ok=True)
    (directory / f"{name}.js").write_text(f'''
import module from "../../build/fused-hybrid.wasm";
import {{ copyWorker }} from "../../bench/byob/copies.js";
export default copyWorker(module, {extra});
''')
    return config(name, "handoff")


def main():
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    configs = {extra: worker(extra) for extra in (0, 4, 16)}
    inputs = load_inputs("""
import { runtimeInputs } from "./bench/staging/stats.js";
console.log(JSON.stringify(runtimeInputs([64])));
""")
    cases = []
    requests = 96
    for label, route, body, expected in inputs:
        runs = {n: [] for n in configs}
        order = list(configs)
        for _ in range(ROUNDS):
            for n in order:
                runs[n].append(measure(configs[n], body, expected, requests, route))
            order.append(order.pop(0))
        cases.append(dict(label=label, size=len(body), extra_writes=runs))
        print(label, {n: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                      for n, samples in runs.items()}, flush=True)
    binary = (OUT / "fused-hybrid.wasm").read_bytes()
    result = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                  workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                  wasm_sha256=hashlib.sha256(binary).hexdigest(), warmup=WARMUP,
                  requests=requests, rounds=ROUNDS, cases=cases)
    (OUT / "copies.json").write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
