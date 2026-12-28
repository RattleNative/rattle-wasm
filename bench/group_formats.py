"""Measure each producer format in a fresh process using the shared Worker."""
import argparse
import base64
import json
from pathlib import Path
import subprocess as sp

from boundary import WARMUP
from group_reuse import REQUESTS, measure
from run import BIN, OUT, ROOT, ROUNDS, WORKERD_CPUS


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="Staged format comparison after check.js")
    args = parser.parse_args()
    if ROUNDS <= 0 or ROUNDS % 4:
        raise ValueError("Use a positive multiple of four rounds")
    fixtures = json.loads(sp.check_output(["node", "--input-type=module", "-e", """
import { formatInputs, produce } from "./bench/groups/format-inputs.js";
console.log(JSON.stringify(formatInputs().filter(f => !f.warm).map(f => ({
  name: f.arm, population: f.population, path: "/events?cell=" + f.label,
  answer: f.expected, body: produce(f).toString("base64"),
}))));
"""], cwd=ROOT))
    cases = []
    for start in range(0, len(fixtures), 4):
        group = fixtures[start:start + 4]
        for clients in (1, 8):
            runs = {f["name"]: [] for f in group}
            for r in range(ROUNDS):
                for i in [0, 1, 3, 2]:
                    f = group[(r + i) % 4]
                    run = measure(args.build / "formats" / "local.capnp", clients, f["path"],
                                  base64.b64decode(f["body"]), f["answer"].encode(), True, staged=True)
                    runs[f["name"]].append(run)
            print(group[0]["population"], clients, "verified", flush=True)
            cases.append(dict(population=group[0]["population"], clients=clients, runs=runs))
    data = dict(workerd=sp.check_output([BIN / "workerd", "--version"], text=True).strip(),
                workerd_cpus=WORKERD_CPUS, rounds=ROUNDS, warmup=WARMUP, requests=REQUESTS, cases=cases)
    (OUT / "group-formats-local.json").write_text(json.dumps(data, indent=2) + "\n")


if __name__ == "__main__":
    main()
