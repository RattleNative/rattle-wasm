"""Compare cumulative stages on one workerd process and HTTP connection."""
from http.client import HTTPConnection
from pathlib import Path
import argparse
import json
import os
import statistics
import subprocess as sp
import time

from run import BIN, OUT, ROOT, ROUNDS, WORKERD_CPUS, config

WARMUP = 48


def measure(path, kib, requests, suite):
    script = """
import { phaseInputs } from "./bench/groups/phase-inputs.js";
import { orderedInputs } from "./bench/groups/ordered-inputs.js";
import { batchedInputs } from "./bench/groups/batched-inputs.js";
import { prefixInputs } from "./bench/groups/prefix-inputs.js";
const inputs = { phases: phaseInputs, ordered: orderedInputs, batched: batchedInputs, prefix: prefixInputs }[process.argv[2]];
const cases = inputs(Number(process.argv[1]));
console.log(JSON.stringify(cases.map(({ label, path, body, expected }) => [label, path, body, expected])));
"""
    cases = json.loads(sp.check_output(
        ["node", "--input-type=module", "-e", script, str(kib), suite], cwd=ROOT))
    order = [k for k, _, _, _ in cases]
    fixtures = {key: (route, body.encode(), answer.encode()) for key, route, body, answer in cases}
    if suite in ("ordered", "batched"):
        width = 3 if suite == "batched" else 2
        bodies = [item[1] for item in fixtures.values()]
        if len(set(bodies)) != 6 // width or any(bodies[i::width] != bodies[::width] for i in range(1, width)):
            raise ValueError("Expected matching uploads within each distinct layout")
    if suite == "prefix" and len(set(item[1] for item in fixtures.values())) != 1:
        raise ValueError("Expected the same upload across thresholds and implementations")
    runs = {key: [] for key in order}
    command = [BIN / "workerd", "serve", "--control-fd=1", path]
    if WORKERD_CPUS:
        command = ["taskset", "-c", WORKERD_CPUS, *command]
    proc = sp.Popen(command, stdout=sp.PIPE)
    try:
        port = json.loads(proc.stdout.readline())["port"]
        conn = HTTPConnection("127.0.0.1", port, timeout=30)
        sched = Path(f"/proc/{proc.pid}/schedstat")

        def batch(key, count):
            route, body, expected = fixtures[key]
            start = int(sched.read_text().split()[0])
            before = time.perf_counter_ns()
            for _ in range(count):
                conn.request("POST", route, body=body)
                response = conn.getresponse()
                if response.status != 200 or response.read() != expected:
                    raise ValueError(f"Unexpected {key} response at {kib} KiB")
            elapsed = time.perf_counter_ns() - before
            cpu = int(sched.read_text().split()[0]) - start
            return dict(main_cpu_us=round(cpu / count / 1000, 3), wall_us=round(elapsed / count / 1000, 3))

        for key in order:
            batch(key, WARMUP)
        for i in range(ROUNDS):
            for offset in [0, 1, 5, 2, 4, 3]:
                key = order[(i + offset) % 6]
                runs[key].append(batch(key, requests))
        conn.close()
        print(kib, {key: round(statistics.median(v["main_cpu_us"] for v in values), 2)
                    for key, values in runs.items()}, flush=True)
        return dict(kib=kib, requests=requests, runs=runs)
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == "__main__":
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    parser = argparse.ArgumentParser(description=__doc__)
    options = parser.add_mutually_exclusive_group()
    options.add_argument("--ordered", action="store_const", dest="suite", const="ordered")
    options.add_argument("--batched", action="store_const", dest="suite", const="batched")
    options.add_argument("--prefix", action="store_const", dest="suite", const="prefix")
    parser.set_defaults(suite="phases")
    suite = parser.parse_args().suite
    path = config(suite, "groups")
    result = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                  workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                  warmup=WARMUP, rounds=ROUNDS,
                  cases=[measure(path, kib, count, suite) for kib, count in [(16, 256), (256, 96), (1024, 32)]])
    (OUT / f"group-{suite}-http.json").write_text(json.dumps(result, indent=2) + "\n")
