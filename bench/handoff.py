"""Measure staged JSON transport costs and complete streaming requests."""
import hashlib
import json
import os
import statistics
import subprocess as sp

from boundary import WARMUP, measure
from run import BIN, OUT, ROOT, WORKERD_CPUS, config

COMPLETE = [f"{mode}-{width}" for width in (1, 2, 4, 8) for mode in ("wasm", "js")]
STAGES = [f"{mode}-{width}" for width in (1, 4) for mode in ("read", "copy", "empty", "wasm")]


def worker(name):
    mode, width = name.rsplit("-", 1)
    imports = ['import module from "../../build/fused-hybrid.wasm";']
    if mode in ("js", "js-packed"):
        imports = ['import { javascript } from "../../bench/handoff.js";']
        handler = f"javascript({width})"
        if mode == "js-packed":
            imports.append('import { summarizePacked } from "../../bench/bytes/rgba.js";')
            handler = f"javascript({width}, summarizePacked)"
    elif mode.startswith("pixel-"):
        imports.append('import { pixelWorker } from "../../bench/pixel-stages.js";')
        handler = f'pixelWorker(module, "{mode.removeprefix("pixel-")}", {width})'
    elif mode in ("wasm", "scalar"):
        if mode == "scalar":
            imports = ['import module from "../../build/fused-scalar-hybrid.wasm";']
        imports.append('import { fusedWorker } from "../../examples/fused/http.js";')
        handler = f"fusedWorker(module, {{ windowsPerRead: {width} }})"
    else:
        imports.append('import { framing } from "../../bench/handoff.js";')
        handler = f'framing(module, "{mode}", {width})'
    directory = OUT / "handoff"
    directory.mkdir(exist_ok=True)
    (directory / f"{name}.js").write_text("\n".join(imports + [f"export default {handler};", ""]))
    return config(name, "handoff")


def fixtures():
    script = """
import { selectInputs, hybridInputs } from "./bench/staging/stats.js";
const extra = hybridInputs.filter(input => ["mixed", "exponents"].includes(input.label));
const inputs = [...selectInputs(["--runtime"]), ...extra];
console.log(JSON.stringify(inputs));
"""
    yield from load_inputs(script)


def load_inputs(script):
    data = sp.check_output(["node", "--input-type=module", "-e", script], cwd=ROOT)
    for case in json.loads(data):
        body = case["body"]
        payload = body.encode() if isinstance(body, str) else bytes(body["data"])
        yield case["label"], case["path"], payload, json.loads(case["expected"])


def compare(configs, names, label, route, body, expected):
    requests = 512 if len(body) <= 16384 else 64
    order = names.copy()
    runs = {name: [] for name in order}
    for _ in range(len(names)):
        for name in order:
            check = expected
            if name.startswith(("read-", "copy-", "empty-")):
                check = dict(records=len(body) // 64, matched=0, count=0, sum=0, min=None, max=None)
            runs[name].append(measure(configs[name], body, check, requests, route))
        order.append(order.pop(0))
    print(label, {name: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                  for name, samples in runs.items()}, flush=True)
    return dict(label=label, route=route, size=len(body), requests=requests, rounds=len(names), runs=runs)


def main():
    configs = {name: worker(name) for name in dict.fromkeys(COMPLETE + STAGES)}
    cases = []
    for label, route, body, expected in fixtures():
        if label == "stats-1MiB":
            assert all(len(line) == 64 and line.endswith(b"\n") for line in body.splitlines(True))
            cases.append(compare(configs, STAGES, "stages", route, body, expected))
        cases.append(compare(configs, COMPLETE, label, route, body, expected))
    binary = (OUT / "fused-hybrid.wasm").read_bytes()
    results = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                   workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                   wasm_sha256=hashlib.sha256(binary).hexdigest(), warmup=WARMUP, cases=cases)
    (OUT / "handoff.json").write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    main()
