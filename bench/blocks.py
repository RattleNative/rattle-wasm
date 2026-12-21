"""Compare the same POST requests across two versions of three Workers."""
import json
import os
import statistics
import subprocess as sp

from boundary import WARMUP, fixtures, measure
from run import BIN, OUT, ROUNDS, WORKERD_CPUS, config


def inputs():
    for size in [64, 16384, 32728]:
        body = (b"one two\tthree\n" * (size // 14 + 1))[:size]
        yield "words", "ASCII", body, dict(lines=body.count(b"\n"), words=len(body.split()), bytes=size)
    for size in [64, 16384, 65496]:
        body = bytes((i * 73 + (i >> 3)) & 255 for i in range(size))
        expected = bytearray(body)
        for i in range(0, size, 4):
            r, g, b = body[i:i + 3]
            y = (77 * r + 150 * g + 29 * b + 128) >> 8
            expected[i:i + 3] = bytes([y] * 3)
        yield "grayscale", "RGBA", body, bytes(expected)
    for label, body, expected in fixtures():
        if len(body) >= 16384:
            yield "reports", label, body, expected


def main():
    if ROUNDS < 1:
        raise ValueError("ROUNDS must be positive")
    cases = []
    for example, label, body, expected in inputs():
        control = "hono-stats" if example == "reports" else "hono-" + example
        names = ["prior-" + example, example, control]
        paths = {name: config(name, "lowering" if name == "hono-stats" else "blocks") for name in names}
        route = "/http/latency" if example == "reports" else "/"
        requests = 32 if len(body) > 65536 else 512
        runs = {name: [] for name in names}
        for _ in range(ROUNDS):
            for name in names:
                runs[name].append(measure(paths[name], body, expected, requests, route))
            names.append(names.pop(0))
        cases.append(dict(example=example, label=label, size=len(body), requests=requests, runs=runs))
        print(label, len(body), {name: round(statistics.median(r["main_cpu_us"] for r in samples), 2)
                                 for name, samples in runs.items()}, flush=True)
    report = dict(baseline=(OUT / "blocks/revision").read_text().strip(), workerd_cpus=WORKERD_CPUS,
                  driver_cpus=sorted(os.sched_getaffinity(0)), rounds=ROUNDS, warmup=WARMUP,
                  workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(), cases=cases)
    (OUT / "blocks-http.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    main()
