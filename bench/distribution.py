"""Compare one or two Wasm scans with a one-pass JavaScript baseline."""
import argparse
import hashlib
import json
import os
import random
import statistics
import subprocess as sp

from boundary import WARMUP, measure
from handoff import load_inputs
from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config


def varied():
    rng = random.Random(42)
    rows = []
    matched = []
    bins = [0] * 4
    for i in range(8192):
        value = rng.randrange(10 ** (1 + i % 4))
        cached = rng.randrange(4) == 0
        status = rng.choice([200, 204, 299, 404, 503])
        fields = list(dict(cached=cached, status=status, duration_ms=value,
                           trace=[i, {"name": "edge", "id": i % 11}]).items())
        rng.shuffle(fields)
        line = json.dumps(dict(fields), separators=(",", ":")).encode()
        rows.append(line.ljust(127) + b"\n")
        if not cached and status < 300:
            matched.append(value)
            bins[(value >= 10) + (value >= 100) + (value >= 1000)] += 1
    yield "nested-1MiB", "/latency", b"".join(rows), dict(
        records=len(rows), matched=len(matched), sum=sum(matched), min=min(matched), max=max(matched), bins=bins)

    pixels = bytearray(rng.randbytes(1048576))
    pixels[3::4] = bytes(255 * rng.getrandbits(1) for _ in range(len(pixels) // 4))
    bins = [0] * 4
    luma = 0
    for r, g, b in zip(pixels[::4], pixels[1::4], pixels[2::4]):
        y = (77 * r + 150 * g + 29 * b + 128) >> 8
        bins[y // 64] += 1
        luma += y
    yield "mixed-1MiB", "/rgba", bytes(pixels), dict(
        pixels=len(pixels) // 4, opaque=pixels[3::4].count(255), luma=luma, bins=bins)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--varied", action="store_true", help="Use nested rows and pseudorandom pixels")
    args = parser.parse_args()
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    names = ["hono", "separate", "combined"]
    configs = {name: config(name, "distribution") for name in names}
    inputs = varied() if args.varied else load_inputs("""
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
    output = OUT / ("distribution-varied.json" if args.varied else "distribution.json")
    output.write_text(json.dumps(result, indent=2) + "\n")


if __name__ == "__main__":
    main()
