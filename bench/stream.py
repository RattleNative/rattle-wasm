"""Compare event upload sizes over loopback with a bounded client buffer."""
from http.client import HTTPConnection
from pathlib import Path
import argparse
import json
import os
import platform
import statistics
import subprocess as sp
import time

from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config, memory

# Repeat one 16 KiB block. Exactly half of its 256 records contribute 17.
BLOCK = b"".join(
    (b'{"ok":' + flag + b',"value":17,"source":"sensor-0123456789","zone":4}').ljust(63) + b"\n"
    for flag in (b"true", b"false") * 128
)
assert len(BLOCK) == 16384
VARIANTS = ["hono", "plain", "wasm", "buffered"]
WARMUP = 32


def upload(conn, blocks):
    conn.putrequest("POST", "/events")
    conn.putheader("Content-Length", str(blocks * len(BLOCK)))
    conn.endheaders()
    for _ in range(blocks):
        conn.send(BLOCK)
    response = conn.getresponse()
    body = response.read()
    expected = f'{{"records":{blocks*256},"matched":{blocks*128},"sum":{blocks*128*17}}}'.encode()
    if response.status != 200 or body != expected:
        raise ValueError((response.status, body[:200], expected))


def measure(path, blocks, requests):
    command = [BIN / "workerd", "serve", "--control-fd=1", path]
    if WORKERD_CPUS:
        command = ["taskset", "-c", WORKERD_CPUS, *command]
    proc = sp.Popen(command, stdout=sp.PIPE)
    try:
        port = json.loads(proc.stdout.readline())["port"]
        conn = HTTPConnection("127.0.0.1", port, timeout=30)
        for _ in range(WARMUP):
            upload(conn, 1)
        warm = memory(proc.pid)["VmRSS"]
        sched = Path(f"/proc/{proc.pid}/schedstat")
        cpu = int(sched.read_text().split()[0])
        start = time.perf_counter_ns()
        for _ in range(requests):
            upload(conn, blocks)
        elapsed = time.perf_counter_ns() - start
        cpu = int(sched.read_text().split()[0]) - cpu
        conn.close()
        return dict(warm_kib=warm, peak_kib=memory(proc.pid)["VmHWM"],
                    wall_ms=round(elapsed / requests / 1e6, 4),
                    main_cpu_ms=round(cpu / requests / 1e6, 4))
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--schema", action="store_true", help="Compare the event scanners with streaming JS")
    schema = parser.parse_args().schema
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    variants = ["hono", "plain", "generic", "wasm"] if schema else VARIANTS
    configs = {name: config(name, "events") for name in variants}
    if not schema:
        configs["bounded"] = config("bounded", "events")
    cases = []
    for blocks, requests in [(1, 256), (64, 8), (512, 2), (2048, 1)]:
        names = list(configs) if blocks == 1 else variants
        runs = {name: [] for name in names}
        for i in range(ROUNDS):
            for name in names[i % len(names):] + names[:i % len(names)]:
                runs[name].append(measure(configs[name], blocks, requests))
        size = len(BLOCK) * blocks
        cases.append(dict(size=size, requests=requests, runs=runs))
        for name, samples in runs.items():
            wall, cpu, peak = (statistics.median(s[key] for s in samples)
                               for key in ("wall_ms", "main_cpu_ms", "peak_kib"))
            print(f"{size:9} B {name:9} {wall:8.3f} ms {cpu:8.3f} CPU ms "
                  f"{size / 2**20 * 1000 / wall:6.1f} MiB/s {peak / 1024:6.1f} MiB peak", flush=True)
    report = dict(kernel=platform.release(), workerd_cpus=WORKERD_CPUS,
                  driver_cpus=sorted(os.sched_getaffinity(0)), rounds=ROUNDS, warmup=WARMUP,
                  workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                  module_bytes=(OUT / "events.wasm").stat().st_size, cases=cases)
    if schema:
        report["generic_bytes"] = (OUT / "events-generic.wasm").stat().st_size
    filename = "schema-http.json" if schema else "stream.json"
    (OUT / filename).write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
