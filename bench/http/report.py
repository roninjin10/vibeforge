"""Validate a complete run and generate a self-contained comparison."""
import json
import math
from pathlib import Path
from statistics import median
import sys

servers = ["irforge", "bun-ts", "bun-aot", "node-ts", "rust", "go"]
routes = ["root", "post", "id", "encode", "decode", "upload"]


def load(path, servers=servers, routes=routes):
    samples = [json.loads(line) for line in Path(path).read_text().splitlines()]
    by_key = {}
    for row in samples:
        key = (row["server"], row["route"], row["round"])
        if key in by_key:
            raise ValueError(f"duplicate sample {key}")
        by_key[key] = row
        if not (row["requests"] > 0 and row["seconds"] > 0 and
                math.isclose(row["rps"], row["requests"] / row["seconds"]) and
                0 < row["p50ms"] <= row["p99ms"]):
            raise ValueError(f"invalid measurement {key}")
    rounds = range(1 + max(x["round"] for x in samples))
    if len({x["connections"] for x in samples}) != 1:
        raise ValueError("inconsistent concurrency")
    if set(by_key) != {(s, r, i) for s in servers for r in routes for i in rounds}:
        raise ValueError("expected one sample per server, route and round")
    return samples


def paired(path, control):
    name = "Bun TS" if control == "bun-ts" else "Bun AOT"
    names = ["irforge", control]
    tests = ["encode", "decode"]
    data = load(path, names, tests)
    lines = []
    for route in tests:
        rows = {name: {r["round"]: r["rps"] for r in data
                       if r["server"] == name and r["route"] == route} for name in names}
        a, b = rows.values()
        ratios = [a[i] / b[i] for i in a]
        label = "Serialize" if route == "encode" else "Deserialize"
        cells = [label, f"{median(a.values()):,.0f}", f"{median(b.values()):,.0f}",
                 f"{median(ratios):.3f}×", f"{min(ratios):.2f}–{max(ratios):.2f}×"]
        print(*cells)
        lines.append("<tr>" + "".join(f"<td>{cell}</td>" for cell in cells) + "</tr>")
    return f"""
    <section style="margin-top:16px">
    <h2>Follow-up · VibeForge vs {name}</h2>
    <p>Both servers stayed warm. Each took turns going first in {len(data)//4}
    back-to-back pairs per route. The ratio compares VibeForge to Bun within
    each pair. A ratio above 1 means higher throughput for VibeForge.</p>
    <div class="wrap"><table><thead><tr><th>Workload</th><th>VibeForge req/s</th>
    <th>{name} req/s</th><th>Median ratio</th><th>Range</th></tr></thead>
    <tbody>{"".join(lines)}</tbody></table></div></section>"""


if __name__ == "__main__":
    samples = load(sys.argv[1])
    print("Total successful requests", sum(x["requests"] for x in samples))
    print("Median requests per second", *routes)
    for name in servers:
        print(name, *[round(median(x["rps"] for x in samples
              if x["server"] == name and x["route"] == route)) for route in routes])
    html = Path(__file__).with_name("report.html").read_text()
    followups = [paired(path, control) for path, control in
                 zip(sys.argv[3:], ["bun-ts", "bun-aot"])]
    html = html.replace("<!--PAIRED-->", "".join(followups))
    Path(sys.argv[2]).write_text(html.replace("/*SAMPLES*/[]", json.dumps(samples)))
