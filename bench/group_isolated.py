"""Measure fresh workerd processes with the exact gated deployment bundles."""
from http.client import HTTPConnection
from pathlib import Path
import argparse
import json
import os
import subprocess as sp
import time

from handoff import load_inputs
from run import BIN, OUT, WORKERD_CPUS, memory

PAIRS = 24
BURSTS = 8


def measure(config, fixtures):
    command = [BIN / "workerd", "serve", "--control-fd=1", config]
    if WORKERD_CPUS:
        command = ["taskset", "-c", WORKERD_CPUS, *command]
    start = time.perf_counter_ns()
    proc = sp.Popen(command, stdout=sp.PIPE)
    try:
        port = json.loads(proc.stdout.readline())["port"]
        ready = time.perf_counter_ns()
        conn = HTTPConnection("127.0.0.1", port, timeout=30)

        def send(fixture, first=False):
            path, body, expected = fixture
            conn.request("POST", path, body=body, headers={"X-Stage-Key": "local"})
            response = conn.getresponse()
            actual = response.read()
            end = time.perf_counter_ns()
            if response.status != 200 or actual != expected or response.getheader("X-Stage-First") != str(int(first)):
                raise ValueError("Unexpected response or isolate change")
            return end

        first = send(fixtures[0], first=True)
        initial = memory(proc.pid)
        for _ in range(BURSTS):
            for fixture in fixtures:
                send(fixture)
        final = memory(proc.pid)
        conn.close()
        return dict(ready_us=round((ready - start) / 1000, 3), first_us=round((first - start) / 1000, 3),
                    initial_kib=initial["VmRSS"], final_kib=final["VmRSS"], peak_kib=final["VmHWM"])
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="Staged directory after running check.js")
    root = parser.parse_args().build
    fixtures = [(path, body, json.dumps(expected, separators=(",", ":")).encode())
                for _, path, body, expected in load_inputs("""
import { selectInputs } from "./bench/staging/stats.js";
console.log(JSON.stringify(selectInputs(["--group-isolated"])));
""")]
    names = ["jsbins", "wasmbins"]
    runs = []
    for i in range(PAIRS):
        runs.append({name: measure(root / name / "local.capnp", fixtures) for name in names})
        names.reverse()
    data = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)), bursts=BURSTS, runs=runs)
    (OUT / "group-isolated-local.json").write_text(json.dumps(data, indent=2) + "\n")
