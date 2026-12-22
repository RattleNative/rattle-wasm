"""Compare literal Fetch routing and Hono with identical SIMD workloads."""
from http.client import HTTPConnection
import argparse
import hashlib
import json
import os
import statistics
import subprocess as sp

from boundary import WARMUP, measure
from handoff import fixtures
from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config

READERS = ("byob", "default", "chunks", "aligned", "buffer")


def build(name, router=None, reader=None):
    directory = OUT / "handoff"
    directory.mkdir(exist_ok=True)
    imports = ['import module from "../../build/fused-hybrid.wasm";']
    if router is None:
        imports.append('import { probe } from "../../bench/transport-probe.js";')
        handler = "probe(module)"
    else:
        imports.append('import { transportWorker, directRoutes } from "../../bench/transport.js";')
        if router == "hono":
            imports.append('import { routes } from "../../examples/fused/http.js";')
        handler = f'transportWorker(module, {"routes" if router == "hono" else "directRoutes"}, "{reader}")'
    (directory / f"{name}.js").write_text("\n".join(imports + [f"export default {handler};", ""]))
    return config(name, "handoff")


def observe(path, body, expected):
    proc = sp.Popen([BIN / "workerd", "serve", "--control-fd=1", path], stdout=sp.PIPE)
    try:
        conn = HTTPConnection("127.0.0.1", json.loads(proc.stdout.readline())["port"], timeout=30)
        probes = {reader: [] for reader in READERS}
        for _ in range(8):
            for reader in READERS:
                conn.request("POST", "/" + reader, body=body)
                response = conn.getresponse()
                row = json.loads(response.read())
                if response.status != 200 or row.pop("result") != expected or row["copied"] != len(body):
                    raise ValueError("Unexpected RGBA probe response")
                probes[reader].append(row)
        conn.close()
        return probes
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def image_cases(sizes):
    for label, route, body, expected in fixtures():
        if route != "/rgba":
            continue
        if not sizes:
            yield label, body, expected
        elif label == "rgba-1MiB":
            # Each 16-byte unit contains four pixels, one opaque, with total luma 510.
            for kib in (4, 16, 32, 64, 128, 256, 512, 1024):
                groups = kib * 64
                yield f"{kib}KiB", body[:groups * 16], dict(pixels=groups * 4, opaque=groups, luma=groups * 510)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sizes", action="store_true", help="Compare Hono BYOB and buffering by size")
    sizes = parser.parse_args().sizes
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    binary = (OUT / "fused-hybrid.wasm").read_bytes()
    results = dict(wasm_sha256=hashlib.sha256(binary).hexdigest(),
                   workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                   workerd_cpus=WORKERD_CPUS, driver_cpus=sorted(os.sched_getaffinity(0)),
                   warmup=WARMUP, rounds=ROUNDS, http=[])
    readers = ("byob", "buffer") if sizes else READERS
    routers = ("hono",) if sizes else ("hono", "direct")
    configs = {f"{router}-{reader}": build(f"transport-{router}-{reader}", router, reader)
               for reader in readers for router in routers}
    probe = None if sizes else build("transport-probe")
    for label, body, expected in image_cases(sizes):
        probes = observe(probe, body, expected) if probe else {}
        requests = 512 if len(body) <= 16384 else 64
        order = list(configs)
        runs = {key: [] for key in order}
        for _ in range(ROUNDS):
            for key in order:
                runs[key].append(measure(configs[key], body, expected, requests, "/rgba"))
            order.append(order.pop(0))
        print(label, {key: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                      for key, samples in runs.items()}, flush=True)
        results["http"].append(dict(label=label, size=len(body), requests=requests, probes=probes,
                                    sha256=hashlib.sha256(body).hexdigest(), expected=expected, runs=runs))
    output = OUT / ("transport-sizes.json" if sizes else "transport.json")
    output.write_text(json.dumps(results, indent=2) + "\n")


if __name__ == "__main__":
    main()
