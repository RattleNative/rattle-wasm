"""Compare the same streaming adapters with old, new, and JavaScript kernels."""
import argparse
import json
import os
import statistics
import subprocess as sp

from boundary import WARMUP, measure, parser_workers
from run import BIN, OUT, ROOT, ROUNDS, WORKERD_CPUS, config


def expected(body, words):
    if words:
        return dict(lines=body.count(b"\n"), words=len(body.split()), bytes=len(body))
    rows = [json.loads(line) for line in body.splitlines()]
    values = [r["duration_ms"] for r in rows if not r["cached"] and 200 <= r["status"] < 300]
    return dict(records=len(rows), matched=len(values), count=len(values),
                sum=sum(values), min=min(values), max=max(values))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--numeric", action="store_true", help="Compare numeric array scanners")
    numeric = parser.parse_args().numeric
    reports = parser_workers(["latency-prior", "latency-hybrid"])
    reports["hono-stats"] = config("hono-stats", "lowering")
    words = {}
    if not numeric:
        names = ["iterator-stream", "words-stream", "hono-stream"]
        words = {name: config(name, "word-stream") for name in names}
    script = """
import { inputs } from "./bench/scan-inputs.js";
console.log(JSON.stringify([...inputs(process.argv[1] === "numeric")]));
"""
    command = ["node", "--input-type=module", "-e", script, "numeric" if numeric else "all"]
    fixtures = json.loads(sp.check_output(command, cwd=ROOT))
    cases = []
    if ROUNDS < 1 or ROUNDS % 3:
        raise ValueError("Use a positive multiple of three rounds")
    for case in fixtures:
        text = case.get("words", False)
        variants = words if text else reports
        body = case["body"].encode() * 64
        check = expected(body, text)
        route = "/" if text else "/http/latency"
        order = list(variants)
        runs = {name: [] for name in order}
        for _ in range(ROUNDS):
            for name in order:
                runs[name].append(measure(variants[name], body, check, 32, route))
            order.append(order.pop(0))
        cases.append(dict(label=case["label"], size=len(body), runs=runs))
        print(case["label"], {name: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                              for name, samples in runs.items()}, flush=True)
    report = dict(iterator=None if numeric else (OUT / "scan/reader").read_text().strip(),
                  baseline=(OUT / "scan/revision").read_text().strip(), workerd_cpus=WORKERD_CPUS,
                  driver_cpus=sorted(os.sched_getaffinity(0)), rounds=ROUNDS, warmup=WARMUP, requests=32,
                  workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(), cases=cases)
    output = "numeric-http.json" if numeric else "scan-stream-http.json"
    (OUT / output).write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
