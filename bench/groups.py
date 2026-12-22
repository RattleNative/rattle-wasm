"""Measure cumulative latency reports at four resolutions in workerd."""
import argparse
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", action="store_true", help="Compare object, packed, and Wasm output")
    output = parser.parse_args().output
    order = ["hono", "combined", "packed", "output"] if output else ["hono", "separate", "combined"]
    configs = {name: config(name, "groups") for name in order}
    inputs = load_inputs("""
import { groupInputs } from "./bench/groups/fixtures.js";
console.log(JSON.stringify([16, 256, 1024].flatMap(groupInputs)));
""")
    cases = []
    for label, route, body, expected in inputs:
        requests = 256 if len(body) == 16384 else 64 if len(body) == 262144 else 32
        runs = {name: [] for name in order}
        for _ in range(ROUNDS):
            for name in order:
                runs[name].append(measure(configs[name], body, expected, requests, route))
            order.append(order.pop(0))
        cases.append(dict(label=label, size=len(body), requests=requests, runs=runs))
        print(label, {n: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                      for n, samples in runs.items()}, flush=True)
    modules = {}
    for name in ("combined", "output" if output else "separate"):
        binary = (OUT / f"groups-{name}.wasm").read_bytes()
        modules[name] = dict(size=len(binary), sha256=hashlib.sha256(binary).hexdigest())
    result = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                  workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                  modules=modules, warmup=WARMUP, rounds=ROUNDS, cases=cases)
    path = OUT / ("group-output-http.json" if output else "groups-http.json")
    path.write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
