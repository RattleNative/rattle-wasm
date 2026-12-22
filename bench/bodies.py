"""Compare whole-body reads with four-window streaming on bounded uploads."""
import hashlib
import json
import os
import statistics
import subprocess as sp

from boundary import WARMUP, measure
from handoff import load_inputs
from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config


def worker(name):
    directory = OUT / "handoff"
    directory.mkdir(exist_ok=True)
    (directory / f"{name}.js").write_text(f'''
import module from "../../build/fused-hybrid.wasm";
import {{ bodyWorker }} from "../../bench/staging/bodies.js";
export default bodyWorker(module, {json.dumps(name == "buffered")});
''')
    return config(name, "handoff")


def main():
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    configs = {name: worker(name) for name in ("stream", "buffered")}
    inputs = load_inputs("""
import { runtimeInputs } from "./bench/staging/stats.js";
console.log(JSON.stringify(runtimeInputs([1, 2, 4, 8, 16, 64])));
""")
    cases = []
    for label, route, body, expected in inputs:
        requests = 512 if len(body) <= 16384 else 128 if len(body) <= 131072 else 64
        runs = {name: [] for name in configs}
        for i in range(ROUNDS):
            for name in (reversed(configs) if i % 2 else configs):
                read = "buffer" if name == "buffered" and len(body) <= 65536 else "stream"
                runs[name].append(measure(configs[name], body, expected, requests, route, stage_read=read))
        cases.append(dict(label=label, size=len(body), requests=requests, runs=runs))
        print(label, {name: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                      for name, samples in runs.items()}, flush=True)
    binary = (OUT / "fused-hybrid.wasm").read_bytes()
    result = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                  workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                  wasm_sha256=hashlib.sha256(binary).hexdigest(), warmup=WARMUP, rounds=ROUNDS, cases=cases)
    (OUT / "bodies.json").write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
