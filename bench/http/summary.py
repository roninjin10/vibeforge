"""Text-only report. Pair by route and round, independent of execution order."""
import json
from pathlib import Path
from statistics import median
import sys

path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("specialized.jsonl")
rows = [json.loads(row) for row in path.read_text().splitlines()]
pairs = {}
for sample in rows:
    key = sample["route"], sample["round"]
    pair = pairs.setdefault(key, {})
    if sample["server"] in pair:
        raise ValueError(f"duplicate measurement for {key}")
    pair[sample["server"]] = sample
if not pairs or any(set(p) != {"control", "full"} for p in pairs.values()):
    raise ValueError("missing control or candidate")

print(f"{sum(s['requests'] for s in rows):,} timed requests")
print("Median within-pair throughput. Higher is better. Control = 1.00x.")
print("control   " + "#" * 20 + " 1.00x")
for route in dict.fromkeys(k[0] for k in pairs):
    data = [v for (name, _), v in pairs.items() if name == route]
    ratios = [v["full"]["rps"] / v["control"]["rps"] for v in data]
    rate = median(ratios)
    wins = sum(r > 1 for r in ratios)
    print(f"{route:10s}{'#' * round(rate * 20)} {rate:.2f}x ({wins}/{len(data)} wins)")
print("\nP99 milliseconds, lower is better. Control -> candidate")
for route in dict.fromkeys(k[0] for k in pairs):
    data = [v for (name, _), v in pairs.items() if name == route]
    old, new = [median(p[s]["p99ms"] for p in data) for s in ("control", "full")]
    print(f"{route:10s}{old:7.3f} -> {new:7.3f}")
