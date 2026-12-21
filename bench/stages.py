"""Measure batched synchronous stages on the workerd event-loop thread."""
import http.client
import json
from pathlib import Path
from statistics import median
import subprocess as sp

from run import BIN, OUT, config


def measure(proc):
    client = http.client.HTTPConnection("127.0.0.1", json.loads(proc.stdout.readline())["port"], timeout=15)
    stats = Path(f"/proc/{proc.pid}/schedstat")

    def cpu():
        return int(stats.read_text().split()[0])

    paths = ["/health", "/users/42", "/assets/css/app.css", "/org/a/items/42"]
    hits = [(0, ""), (7, "42"), (8, "css/app.css"), (9, "a/items/42")]
    expected = {
        "pathname": sum(map(len, paths)),
        "lookup": sum(len(capture) for _, capture in hits),
        "stringify": sum(len(json.dumps(dict(id=i, capture=c), separators=(",", ":"))) for i, c in hits),
        "response": 200 * len(paths),
        "fetch": 200 * len(paths),
        "rattleFetch": 200 * len(paths),
    }
    samples = {name: [] for name in expected}
    names = list(samples)
    for round_number in range(20):
        for name in names:
            start = cpu()
            client.request("GET", "/" + name)
            response = client.getresponse()
            data = json.loads(response.read())
            elapsed = cpu() - start
            count = data["iterations"]
            if response.status != 200 or data["sum"] * len(paths) != expected[name] * count:
                raise ValueError(f"Unexpected result for {name}")
            if round_number >= 5:
                samples[name].append(round(elapsed / count, 2))
        names.append(names.pop(0))
    client.close()
    return dict(iterations=count, ns=samples)


if __name__ == "__main__":
    process = sp.Popen([BIN / "workerd", "serve", "--control-fd=1", config("stages")], stdout=sp.PIPE)
    try:
        report = measure(process)
    finally:
        process.terminate()
        process.wait(timeout=10)
    report["workerd"] = sp.check_output([BIN / "workerd", "--version"], text=True).strip()
    report["median_ns"] = {name: median(values) for name, values in report["ns"].items()}
    (OUT / "stages.json").write_text(json.dumps(report, indent=2) + "\n")
    print(report["median_ns"])
