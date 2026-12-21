"""Check recorded samples and print a compact Markdown table."""
import json
import math
import sys
from pathlib import Path
from statistics import median
from run import cases

report = json.loads(Path(sys.argv[1]).read_text())
for arch in ("x64", "arm64"):
    if arch not in report:
        continue
    workers = ["bun", "bun-aot", "vibeforge", "direct", "rust", "cpp"] if arch == "x64" else ["bun", "bun-aot", "rust", "cpp"]
    if set(cases) != set(report[arch]):
        raise ValueError("missing or unexpected workload")
    print(f"\n{arch} · median milliseconds · lower is better\n")
    print("| Workload | " + " | ".join(workers) + " |")
    print("|---|" + "---:|" * len(workers))
    for task, (_, (n, answer)) in cases.items():
        row = report[arch][task]
        samples = row["samplesMs"]
        expected = set(workers)
        if task != "pixels":
            expected.discard("direct")
        if row["n"] != n or row["answer"] != answer or set(samples) != expected:
            raise ValueError((arch, task, "invalid case"))
        for series in samples.values():
            if (len(series) != len(expected) * 2
                    or not all(math.isfinite(t) and t > 0 for t in series)):
                raise ValueError((arch, task, "invalid samples"))
        cells = [f"{median(samples[w]):.2f}" if w in samples else "—" for w in workers]
        print(f"| {task} | " + " | ".join(cells) + " |")
