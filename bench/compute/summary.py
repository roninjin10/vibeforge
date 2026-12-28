"""Check recorded samples and print a compact Markdown table."""
import json
import math
import sys
from pathlib import Path
from statistics import median
from run import cases

report = json.loads(Path(sys.argv[1]).read_text())
# run.py always records x64, plus native measurements on ARM hosts.
architectures = ("x64", "arm64") if report.get("host") == "arm64" or "arm64" in report else ("x64",)
if any(arch not in report for arch in architectures):
    raise ValueError("missing architecture measurements")
lines = []
for arch in architectures:
    workers = ["bun", "bun-aot", "vibeforge", "direct", "rust", "cpp"] if arch == "x64" else ["bun", "bun-aot", "rust", "cpp"]
    if set(cases) != set(report[arch]):
        raise ValueError("missing or unexpected workload")
    lines.append(f"\n{arch} · median milliseconds · lower is better\n")
    lines.append("| Workload | " + " | ".join(workers) + " |")
    lines.append("|---|" + "---:|" * len(workers))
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
                    or not all(type(t) in (int, float) and math.isfinite(t) and t > 0 for t in series)):
                raise ValueError((arch, task, "invalid samples"))
        cells = [f"{median(samples[w]):.2f}" if w in samples else "—" for w in workers]
        lines.append(f"| {task} | " + " | ".join(cells) + " |")
print("\n".join(lines))
