# VibeForge CPU benchmarks

How much time does the same computation take in VibeForge, stock Bun,
Rust and C++? These are local, single-threaded adaptations of two
[Computer Language Benchmarks Game](https://benchmarksgame-team.pages.debian.net/benchmarksgame/)
problems, plus a pixel kernel. They use smaller inputs than the official
performance runs. No HTTP, JSON, startup or compilation time is in the timer.

## Results

Median milliseconds, **lower is better**. [All 268 timed samples](m4.json)
passed the output checks. The Apple M4 host ran x86-64 under Rosetta.
These figures do not establish performance on native Intel or AMD hardware.

| x86-64 under Rosetta | Bun TS | Bun AOT | VibeForge | VibeForge direct | Rust | C++ |
|---|---:|---:|---:|---:|---:|---:|
| Spectral norm | 513.37 | 141.77 | 136.83 | — | 117.56 | 103.31 |
| Fannkuch-redux | 185.06 | 233.93 | 232.36 | — | 348.60 | 257.16 |
| Pixels | 8.02 | 8.59 | 8.84 | 1.26 | 1.30 | 1.32 |

The general VibeForge path finished within 4% of Bun AOT on each task.
Direct lowering reduced the pixel median by about 7× relative to the general
path. The direct, Rust and C++ measurements overlap substantially. For
example, the direct loop ranged from 0.79 to 3.58 ms and Rust from 0.88
to 5.19 ms. Treat their ordering as inconclusive.

A separate native ARM64 run checks the baseline implementations without
Rosetta. VibeForge currently targets x86-64 only.

| Native ARM64 | Bun TS | Bun AOT | Rust | C++ |
|---|---:|---:|---:|---:|
| Spectral norm | 206.00 | 110.07 | 98.04 | 88.20 |
| Fannkuch-redux | 175.08 | 236.60 | 276.62 | 200.96 |
| Pixels | 6.13 | 9.22 | 1.66 | 1.57 |

## Workloads

- [Spectral norm](https://benchmarksgame-team.pages.debian.net/benchmarksgame/description/spectralnorm.html)
  uses 64-bit floats, ten iterations and an implicit 1,600 × 1,600 matrix.
  Each program computes 102,400,000 matrix entries. Check nine decimal places.
- [Fannkuch-redux](https://benchmarksgame-team.pages.debian.net/benchmarksgame/description/fannkuchredux.html)
  visits all 3,628,800 permutations of ten integers in the same order.
  Check both the alternating checksum (73,196) and maximum flips (38).
- [Swap red and blue](../../vibe/fixtures/words/index.ts) in 8,388,608
  packed pixels (32 MiB). Time one in-place pass. Initialization and
  the order-sensitive checksum over every output word happen outside
  the timer. This measures memory bandwidth as well as computation.

## What runs

**VibeForge** takes the same [TypeScript](main.ts) as Bun, checks it with
VibeLang, then bundles and compiles with Bun. The pass list is empty.
**Bun AOT** compiles that TypeScript directly. **Bun** runs it as source.

**Direct** isolates the VibeLang x86-64 backend on the pixel task only.
The [emitter](emit.mjs) extracts the same TypeScript function, checks
the proposed expression with Z3 and emits a packed SSSE3 loop. The C++
harness supplies the input, timer and output check. The other two workloads
require features outside the direct backend's integer expression subset.

The [C++](main.cpp) and [Rust](main.rs) controls use release optimization,
with SSSE3 allowed on x86-64. Neither enables fast math. Each implementation
uses the same algorithms with language-specific array operations, including
Rust slice reversal and rotation. This compares these programs, not the
best possible implementations in each language.

## Method

Each process stays alive. The controller sends one request at a time and
waits for the result before scheduling the next. Process startup, reading
commands and printing results are outside the timer. The controller checks
a small reference case for each worker, then runs two untimed full-size warmups. Every
result must match, including warmups. The controller rotates the starting
position twice so each implementation runs in each position twice.

## Reproduce

Use Node 26.15.1, npm, Python 3.9+, Clang with C++17, Z3, Rust with the
x86-64 standard library, and x86-64 Bun 1.5.0. Run from the repository root
on x86-64 with SSSE3 or on Apple Silicon with Rosetta. On Apple Silicon
install the Rust target with `rustup target add x86_64-apple-darwin`, set
`X64_BUN` and `ARM_BUN` to absolute paths for both builds of the same Bun
revision. Native x86-64 machines only need x64 Bun on PATH. Only macOS
was exercised here.

```sh
npm ci
bash bench/compute/build.sh
python3 -B bench/compute/run.py > build/compute/results.json
python3 -B bench/compute/summary.py build/compute/results.json
```

The setup uses only the public VibeLang compiler. No agent, service
credentials or optional plugins are needed.
