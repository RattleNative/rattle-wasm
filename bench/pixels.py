"""Compare complete /rgba uploads in isolated local workerd processes."""
import argparse
import hashlib
import json
import os
import random
import statistics
import subprocess as sp

from boundary import WARMUP, measure
from handoff import fixtures, worker
from run import BIN, OUT, ROUNDS, WORKERD_CPUS


def images():
    for label, route, body, expected in fixtures():
        if route == "/rgba":
            yield label, body, expected
    # A second alpha distribution exercises the branch in the scalar controls.
    rng = random.Random(42)
    image = bytearray(rng.randbytes(1048576))
    image[3::4] = bytes(255 * rng.getrandbits(1) for _ in range(len(image) // 4))
    luma = sum((77 * r + 150 * g + 29 * b + 128) >> 8
               for r, g, b in zip(image[::4], image[1::4], image[2::4]))
    yield "mixed-alpha-1MiB", bytes(image), dict(pixels=len(image) // 4, opaque=image[3::4].count(255), luma=luma)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stages", action="store_true", help="Measure incremental stream costs")
    stages = parser.parse_args().stages
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    if stages:
        binary = (OUT / "fused-hybrid.wasm").read_bytes()
        results = dict(wasm_sha256=hashlib.sha256(binary).hexdigest())
        cases = [(label, body, expected) for label, route, body, expected in fixtures() if label == "rgba-1MiB"]
        modes = ("pixel-read", "pixel-copy", "pixel-empty", "pixel-full")
    else:
        results = json.loads((OUT / "pixel-kernels.json").read_text())
        cases = list(images())
        modes = ("scalar", "wasm", "js", "js-packed")
    results.update(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                   workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                   warmup=WARMUP, rounds=ROUNDS, http=[])
    for width in ((1, 2, 4, 8) if stages else (1, 4)):
        configs = {mode: worker(f"{mode}-{width}") for mode in modes}
        for label, body, expected in cases:
            requests = 512 if len(body) <= 16384 else 64
            order = list(configs)
            runs = {key: [] for key in order}
            for _ in range(ROUNDS):
                for key in order:
                    check = dict(expected, opaque=0, luma=0) if stages and key != "pixel-full" else expected
                    runs[key].append(measure(configs[key], body, check, requests, "/rgba"))
                order.append(order.pop(0))
            print(width, label, {key: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                                 for key, samples in runs.items()}, flush=True)
            results["http"].append(dict(label=label, windows=width, size=len(body), requests=requests,
                                        sha256=hashlib.sha256(body).hexdigest(), expected=expected, runs=runs))
    output = OUT / ("pixel-stages.json" if stages else "pixels.json")
    output.write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    main()
