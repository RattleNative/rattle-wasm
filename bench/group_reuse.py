"""Compare grouped Workers with a fixed number of overlapping HTTP uploads."""
from http.client import HTTPConnection
from pathlib import Path
import json
import os
import statistics
import subprocess as sp
import time

from boundary import WARMUP
from handoff import load_inputs
from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config, memory

REQUESTS = 96


def measure(path, clients, route, body, answer, observe, *, staged=False, content_type=None):
    command = [BIN / "workerd", "serve", "--control-fd=1", path]
    if WORKERD_CPUS:
        command = ["taskset", "-c", WORKERD_CPUS, *command]
    proc = sp.Popen(command, stdout=sp.PIPE)
    lanes = []
    try:
        port = json.loads(proc.stdout.readline())["port"]
        lanes = [HTTPConnection("127.0.0.1", port, timeout=30) for _ in range(clients)]
        first, rest = body[:4096], body[4096:]

        def burst():
            for conn in lanes:
                conn.putrequest("POST", route)
                conn.putheader("Content-Length", len(body))
                if content_type:
                    conn.putheader("Content-Type", content_type)
                if staged:
                    conn.putheader("X-Stage-Key", "local")
                conn.endheaders(first)
            # Hold every upload below the first read threshold before finishing any.
            if clients > 1:
                time.sleep(0.005)
            for conn in lanes:
                conn.send(rest)
            hits = 0
            for conn in lanes:
                response = conn.getresponse()
                if response.status != 200 or response.read() != answer:
                    raise ValueError("Incorrect grouped response")
                if observe:
                    decision = response.getheader("X-Stage-Spare")
                    if decision not in ("hit", "miss") and not (staged and decision == "sized"):
                        raise ValueError("Missing buffer decision")
                    hits += decision == "hit"
            return hits

        for _ in range(WARMUP // clients):
            burst()
        sched = Path(f"/proc/{proc.pid}/schedstat")
        start = int(sched.read_text().split()[0])
        hits = sum(burst() for _ in range(REQUESTS // clients))
        cpu = int(sched.read_text().split()[0]) - start
        return dict(main_cpu_us=round(cpu / REQUESTS / 1000, 3),
                    peak_kib=memory(proc.pid)["VmHWM"], hits=hits if observe else None)
    finally:
        for conn in lanes:
            conn.close()
        proc.terminate()
        proc.wait(timeout=10)


def main():
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    order = ["hono", "combined", "output", "reused"]
    configs = {name: config(name, "groups") for name in order}
    label, route, body, expected = next(load_inputs("""
import { groupInputs } from "./bench/groups/fixtures.js";
console.log(JSON.stringify(groupInputs().slice(-1)));
"""))
    answer = json.dumps(expected, separators=(",", ":")).encode()
    cases = []
    for clients in [1, 4, 8]:
        runs = {name: [] for name in order}
        for _ in range(ROUNDS):
            for name in order:
                runs[name].append(measure(configs[name], clients, route, body, answer, name == "reused"))
            order.append(order.pop(0))
        cases.append(dict(clients=clients, runs=runs))
        print(clients, "clients, median main CPU us",
              {k: statistics.median(r["main_cpu_us"] for r in v) for k, v in runs.items()},
              "hits", sum(r["hits"] for r in runs["reused"]), flush=True)
    data = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                label=label, rounds=ROUNDS, warmup=WARMUP, requests=REQUESTS, cases=cases)
    (OUT / "group-reuse-http.json").write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main()
