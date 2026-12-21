"""Run after build.sh. One worker computes at a time. All times are milliseconds."""
import contextlib
import json
import math
import os
from pathlib import Path
import platform
import select
import statistics
import subprocess
import sys

base = Path(__file__).resolve().parents[2] / "build" / "compute"
source = "project/main.ts"
cases = {
    "spectral": [(100, "1.274219991"), (1600, "1.274224152")],
    "fannkuch": [(7, "228 16"), (10, "73196 38")],
    "pixels": [(16, "3065247468"), (8388608, "1549291392")],
}


@contextlib.contextmanager
def worker(command):
    with subprocess.Popen(command, cwd=base, text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, bufsize=1) as p:
        def measure(task, case):
            n, expected = case
            p.stdin.write(f"{task} {n}\n")
            p.stdin.flush()
            if not select.select([p.stdout], [], [], 150)[0]:
                raise TimeoutError(command)
            response = p.stdout.readline().strip()
            elapsed, _, answer = response.partition(" ")
            if answer != expected:
                raise ValueError((command, task, n, response, expected))
            ms = float(elapsed)
            if not math.isfinite(ms) or ms < 0:
                raise ValueError(elapsed)
            return ms
        try:
            yield measure
        finally:
            p.terminate()


def experiment(arch, commands):
    results = {}
    with contextlib.ExitStack() as stack:
        ready = {k: stack.enter_context(worker(cmd)) for k, cmd in commands.items()}
        for task, (small, large) in cases.items():
            names = [k for k in ready if k != "direct" or task == "pixels"]
            data = {k: [] for k in names}
            for k in names:
                ready[k](task, small)
            # Two full-size warmups. Balance every position in the rotation.
            rounds = len(names) * 2
            for turn in range(-2, rounds):
                offset = turn % len(names)
                order = names[offset:] + names[:offset]
                for k in order:
                    elapsed = ready[k](task, large)
                    if turn >= 0:
                        if elapsed <= 0:
                            raise ValueError("zero timed duration")
                        data[k].append(round(elapsed, 6))
            results[task] = dict(n=large[0], answer=large[1], samplesMs=data)
            print(arch, task, {k: round(statistics.median(v), 3) for k,v in data.items()},
                  file=sys.stderr, flush=True)
    return results


def version(cmd):
    return subprocess.check_output(cmd, text=True).splitlines()[0]


def bun(arch, key):
    path = os.getenv(key, "bun")
    info = version([path, "-e", "console.log(process.arch, Bun.version, Bun.revision)"])
    if not info.startswith(arch + " "):
        raise ValueError(f"set {key} to a {arch} Bun executable")
    return path, info.split(" ", 1)[1]


if __name__ == "__main__":
    x64, revision = bun("x64", "X64_BUN")
    manifest = json.loads((base / "app.json").read_text())
    if manifest["toolchain"][2] != revision.replace(" ", "+"):
        raise ValueError("Bun versions differ")
    report = dict(host=platform.machine(), os=platform.system(), clang=version(["clang++", "--version"]),
                  rust=version(["rustc", "--version"]), bun=revision, vibelang=manifest["vibelang"],
                  typescript=manifest["typescript"], warmups=2)
    report["x64"] = experiment("x64", {
        "bun": [x64, source], "cpp": ["./cpp"], "vibeforge": ["./app"],
        "rust": ["./rust"], "bun-aot": ["./bun-aot"], "direct": ["./direct"],
    })
    if report["host"] == "arm64":
        arm, arm_revision = bun("arm64", "ARM_BUN")
        if arm_revision != revision:
            raise ValueError("ARM and x64 Bun versions differ")
        report["arm64"] = experiment("arm64", {
            "bun": [arm, source], "cpp": ["./cpp-arm"], "bun-aot": ["./bun-aot-arm"], "rust": ["./rust-arm"],
        })
    print(json.dumps(report, indent=2))
