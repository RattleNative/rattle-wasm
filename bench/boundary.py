"""Measure local HTTP transport with the same fixed-size records as staging."""
from http.client import HTTPConnection
from pathlib import Path
import argparse
import json
import os
import platform
import statistics
import subprocess as sp
import time

from run import BIN, OUT, ROOT, ROUNDS, WORKERD_CPUS, config, memory

BASE = "a6b0ecb59c35766162106ddc747a03fdea412f54"
VARIANTS = ["read", "copy", "before", "full"]
WARMUP = 48


def workers():
    target = OUT / "boundary"
    target.mkdir(exist_ok=True)
    for file in ["fetch.js", "stream.js"]:
        (target / file).write_bytes(sp.check_output(
            ["git", "show", f"{BASE}:examples/events/{file}"], cwd=ROOT))
    configs = {}
    for name in VARIANTS:
        path = "./fetch.js" if name == "before" else "../../examples/events/fetch.js"
        (target / f"{name}.js").write_text(f'''
import {{ createWorker }} from "{path}";
import {{ transport }} from "../../bench/events/transport.js";
export default transport(createWorker, "{name}");
''')
        configs[name] = config(name, "boundary")
    return configs


def fixtures():
    script = """
import { statsInputs, nestedInputs } from "./bench/staging/stats.js";
console.log(JSON.stringify([statsInputs[0].body, nestedInputs[0].body]));
"""
    blocks = json.loads(sp.check_output(["node", "--input-type=module", "-e", script], cwd=ROOT))
    for label, block in zip(["flat", "nested"], blocks):
        assert len(block) == 16384
        for size in [64, 1024, 16384, 1048576]:
            if label == "nested" and size < 16384:
                continue
            body = block[:size].encode() * max(1, size // len(block))
            rows = [json.loads(line) for line in body.splitlines()]
            values = [r["duration_ms"] for r in rows if not r["cached"] and 200 <= r["status"] < 300]
            result = dict(records=len(rows), matched=len(values), count=len(values),
                          sum=sum(values), min=min(values), max=max(values))
            yield label, body, result


def rason_fixtures():
    # Use complete 1 MiB uploads to amortize the HTTP overhead.
    for label, body, expected in fixtures():
        if len(body) == 1048576:
            yield label, body, expected
    yield integer_fixture("numbers", 128, 512)
    yield integer_fixture("late fallback", 128, 512, mixed=True)


def integer_fixture(label, length, width, last=False, mixed=False):
    return array_fixture(label, list(range(length)) + ([False] if mixed else []), width, last)


def array_fixture(label, values, width, last=False):
    fields = dict(cached=False, status=200, duration_ms=7)
    array = dict(x=values)
    row = fields | array if last else array | fields
    return padded_fixture(label, json.dumps(row, separators=(",", ":")), width)


def padded_fixture(label, text, width):
    line = text.encode().ljust(width - 1) + b"\n"
    assert len(line) == width and 1048576 % width == 0
    count = 1048576 // width
    return label, line * count, dict(records=count, matched=count, count=count, sum=count * 7, min=7, max=7)


def array_fixtures():
    for length, width in [(8, 128), (128, 512), (1024, 4096)]:
        for position in ["first", "last"]:
            yield integer_fixture(f"{length} {position}", length, width, last=position == "last")


def hono_fixtures():
    for case in rason_fixtures():
        if case[0] != "numbers":
            yield case
    yield from array_fixtures()


def mixed_fixtures():
    yield from rason_fixtures()
    yield integer_fixture("1024 first", 1024, 4096)
    yield array_fixture("negative", [-i for i in range(1, 129)], 1024)
    yield array_fixture("decimal", [i + 0.5 for i in range(128)], 1024)
    yield array_fixture("signed decimal", [-i - 0.5 for i in range(128)], 1024)
    values = [-i - 0.5 for i in range(128)]
    values[15::16] = [True, None, "a,]", [1, 2], {"id": 4}, False, "雪", 1e-10]
    yield array_fixture("mixed", values, 1024)


def hybrid_fixtures():
    yield from mixed_fixtures()
    for label, numbers in [
        ("spaces", ", ".join(str(i) for i in range(128))),
        ("exponents", ",".join(f"{i}e+2" for i in range(128))),
    ]:
        text = '{"x":[' + numbers + '],"cached":false,"status":200,"duration_ms":7}'
        yield padded_fixture(label, text, 1024)
    yield array_fixture("alternating", [7, True] * 64, 1024)
    yield array_fixture("literals", [False, True, None] * 42, 1024)


def parser_workers(variants):
    target = OUT / "parsers"
    target.mkdir(exist_ok=True)
    configs = {}
    for name in variants:
        namespace = "rason" if name.startswith("rason") else "akashi"
        (target / f"{name}.js").write_text(f'''
import module from "../../build/{name}.wasm";
import {{ latencyWorker }} from "../../examples/rason/http.js";
export default latencyWorker(module, "{namespace}");
''')
        configs[name] = config(name, "parsers")
    return configs


def measure(path, body, expected, requests, route="/http/latency", *, stage_read=None):
    command = [BIN / "workerd", "serve", "--control-fd=1", path]
    if WORKERD_CPUS:
        command = ["taskset", "-c", WORKERD_CPUS, *command]
    proc = sp.Popen(command, stdout=sp.PIPE)
    try:
        port = json.loads(proc.stdout.readline())["port"]
        conn = HTTPConnection("127.0.0.1", port, timeout=30)
        answer = expected if isinstance(expected, bytes) else json.dumps(expected, separators=(",", ":")).encode()

        headers = {"X-Stage-Bytes": str(len(body))} if stage_read else {}

        def post():
            conn.request("POST", route, body=body, headers=headers)
            response = conn.getresponse()
            contents = response.read()
            if stage_read and response.getheader("X-Stage-Read") != stage_read:
                raise ValueError("Unexpected request body reader")
            if response.status != 200 or contents != answer:
                raise ValueError((response.status, contents[:200], answer))

        for _ in range(WARMUP):
            post()
        sched = Path(f"/proc/{proc.pid}/schedstat")
        cpu = int(sched.read_text().split()[0])
        start = time.perf_counter_ns()
        for _ in range(requests):
            post()
        elapsed = time.perf_counter_ns() - start
        cpu = int(sched.read_text().split()[0]) - cpu
        conn.close()
        return dict(main_cpu_us=round(cpu / requests / 1000, 3),
                    wall_us=round(elapsed / requests / 1000, 3), peak_kib=memory(proc.pid)["VmHWM"])
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def main():
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--lowering", action="store_true", help="Compare Wasm backends with Hono JS")
    group.add_argument("--parsers", action="store_true", help="Compare Rason Direct and both Akashi scanners")
    group.add_argument("--rason", action="store_true", help="Isolate header reuse and integer array skipping")
    group.add_argument("--arrays", action="store_true", help="Vary the skipped array size and key position")
    group.add_argument("--arrays-hono", action="store_true", help="Compare the two Workers with Hono JSON.parse")
    group.add_argument("--mixed", action="store_true", help="Measure smaller arenas and mixed array parsing")
    group.add_argument("--hybrid", action="store_true", help="Compare shared SIMD runs with Akashi, Rason and Hono")
    args = parser.parse_args()
    inputs = fixtures
    if args.hybrid:
        inputs = hybrid_fixtures
        configs = parser_workers(["latency", "latency-hybrid", "rason-mixed"])
        configs["hono-stats"] = config("hono-stats", "lowering")
        variants = list(configs)
        baseline = (OUT / "rason-mixed.revision").read_text().strip()
        output = OUT / "hybrid-http.json"
    elif args.arrays_hono or args.mixed:
        inputs = mixed_fixtures if args.mixed else hono_fixtures
        names = ["latency", "rason", "rason-both", "rason-small", "rason-mixed"] if args.mixed else ["latency", "rason-both"]
        configs = parser_workers(names)
        configs["hono-stats"] = config("hono-stats", "lowering")
        variants = list(configs)
        baseline = (OUT / "rason.revision").read_text().strip()
        output = OUT / ("mixed-http.json" if args.mixed else "arrays-hono-http.json")
    elif args.parsers or args.rason or args.arrays:
        variants = ["latency", "latency-generic", "rason"]
        output = OUT / "parsers-http.json"
        if args.arrays:
            inputs = array_fixtures
            variants = ["latency", "rason", "rason-both"]
            output = OUT / "arrays-http.json"
        elif args.rason:
            inputs = rason_fixtures
            output = OUT / "rason-http.json"
            variants.extend(["rason-cache", "rason-numbers", "rason-both"])
        configs = parser_workers(variants)
        baseline = (OUT / "rason.revision").read_text().strip()
    elif args.lowering:
        variants = ["reports-before", "reports", "hono-stats"]
        configs = {name: config(name, "lowering") for name in variants}
        baseline = (OUT / "lowering-baseline/revision").read_text().strip()
        output = OUT / "lowering-http.json"
    else:
        variants = VARIANTS
        configs = workers()
        baseline = BASE
        output = OUT / "boundary-http.json"
    cases = []
    for label, body, expected in inputs():
        requests = 32 if len(body) > 16384 else 512
        framed = dict(records=expected["records"], matched=0, count=0, sum=0, min=None, max=None)
        runs = {name: [] for name in variants}
        for i in range(ROUNDS):
            start = i % len(variants)
            for name in variants[start:] + variants[:start]:
                check = framed if name in ("read", "copy") else expected
                runs[name].append(measure(configs[name], body, check, requests))
        cases.append(dict(label=label, size=len(body), requests=requests, runs=runs))
        print(label, len(body), {name: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                                 for name, samples in runs.items()}, flush=True)
    report = dict(baseline=baseline, kernel=platform.release(), workerd_cpus=WORKERD_CPUS,
                  driver_cpus=sorted(os.sched_getaffinity(0)), rounds=ROUNDS, warmup=WARMUP,
                  workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(), cases=cases)
    output.write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
