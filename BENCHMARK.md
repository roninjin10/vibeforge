# Guillotine benchmark

Tested on an Apple M4 with Zig 0.17.1, LLVM 23.1.7, Z3 5.5.0 and rustc
1.100.1. The source was [Guillotine 20b4c24](https://github.com/evmts/guillotine/tree/20b4c244081fef4beb8cafea632d82989cc3e787).
All results are local observations. This machine was shared with other
workloads. Neither timing nor correctness should be extrapolated to mainnet.

## Full benchmark executable

Both builds used the same 142 MiB of unoptimized Zig bitcode from
guillotine-bench-blocks. IRForge ran the rule `i32 (or x 0) = x`
before Clang -O3. Three instructions matched. All six object files had
the same SHA-256 digest, `36de5e12e8d635308e572b27e5fa97b2cfe1efba6888297f48fc35562b351536`.
This rule offers no machine-code improvement on this workload.

| Pipeline | Bitcode to object, seconds | Median | Warm block median |
|---|---|---:|---:|
| LLVM -O3 | 53.44, 57.83, 64.71 | 57.83 s | 1.38 ms |
| IRForge then LLVM -O3 | 62.85, 80.10, 57.97 | 62.85 s | 1.37 ms |

The observed compile median rose 8.7%. The ranges overlap. Runtime differed by
only 0.01 ms and the two batches differed by 0.01 ms or tied.
Keep the chain empty by default.

- Timed Clang invocations included plugin startup, proof and code generation.
  Zig frontend compilation, native dependencies and linking were excluded.
  Order was candidate/control, control/candidate, candidate/control.
- Each object was linked through Guillotine's existing benchmark build.
  Two rounds of ten processes per variant alternated execution order. Each
  process did five warmups and 101 timed iterations. The table pools the
  20 reported warm medians per variant. [Raw measurements](bench/results/full.json)
- The [synthetic block](bench/block.mjs) calls one contract that repeatedly
  adds constants. Both binaries matched all 1,024 expected statuses and gas
  counts, all 34,092,032 gas and the same final state digest. This checks
  the replay path on a deliberately narrow workload.
- Both compilations warned about unrecognized CPU features. Rust debug
  stripping also warned about a missing libLLVM during dependency builds.
  Both executables linked and ran. The stock `zig build verify-ir` target
  stopped at the stale jit.Options field-count check in
  [verify_exports.zig](https://github.com/evmts/guillotine/blob/20b4c244081fef4beb8cafea632d82989cc3e787/verify/zig/verify_exports.zig#L655)
  before IRForge ran. The full upstream verification suite remains unverified.

## Replacing the IR optimizer

[Six exported kernels](tests/guillotine.zig) import Guillotine's actual
verified_ops.zig. The control runs opt -O3. The alternatives run only
IRForge, either empty or with `i256 (xor 0 x) = x`. All use llc -O3.
Each test checks 100,000 deterministic inputs against a C++ oracle, then
executes four million loop iterations. All checksums matched.

| Pipeline | First compile | First runtime | Repeat compile | Repeat runtime |
|---|---:|---:|---:|---:|
| LLVM -O3 | 41.68 ms | 27.49 ms | 36.07 ms | 26.87 ms |
| IRForge empty | 35.75 ms | 19.73 ms | 33.72 ms | 28.56 ms |
| IRForge XOR rule | 41.71 ms | 20.55 ms | 37.98 ms | 27.37 ms |

Each column reports medians from 15 samples per pipeline. Each batch
rotates the starting pipeline, discards the first of six trials, and
includes process startup and code generation in compile time. The host
was less busy at the beginning of the repeat. The empty chain compiled
faster in both comparisons. The apparent runtime win reversed on repeat.
The XOR rule removed one instruction, with no consistent advantage.
[First samples](bench/results/kernels.json) and [repeat samples](bench/results/kernels-repeat.json)
show the variance. No candidate warrants promotion on this evidence.

## Reproduce

After building IRForge and setting up Zig, Rust and Cargo on PATH, run
the following from the IRForge root. Run the replay command a second
time for a second batch of ten processes. See the [setup guide](README.md).

```sh
bench/prepare.sh /path/to/guillotine
node bench/compare.mjs
bench/full.sh /path/to/guillotine library/or-zero.chain
# Set dir to the build/full.* directory printed by the previous command.
node bench/replay.mjs "$dir/block.json" "$dir/stock/bin/guillotine-bench-blocks" "$dir/forge/bin/guillotine-bench-blocks"
```

## Proof and matching throughput

The C++ engine now computes reachable blocks once per module and indexes
potential rule matches by opcode and integer width. Inserting new operations
reenables all later rules in that block. For multi-rule chains, a single
Z3 query asks whether any step can fail. Only UNSAT proves a batch. Other
outcomes fall back to the individual checks before the first IR mutation.

Compared with 2919d84 on the same Mac, the following medians cover a CLI
invocation including startup, parsing, proof, matching, verification and IR
printing. Each pair alternates order over 12 measured repetitions after
warmup. The harness verifies byte-identical IR and diagnostics. The host
was shared, with other builds running. Small differences can be noise.

| Module and chain | Prior | New |
| --- | ---: | ---: |
| Six Guillotine kernels, six library rules | 19.48 ms | 13.60 ms |
| 3,000 synthetic functions, one rule | 30.05 ms | 25.77 ms |
| Same functions, six library rules | 33.91 ms | 28.00 ms |
| Same functions, 54 rules | 156.50 ms | 31.70 ms |

The synthetic input stresses scanning and proving mostly inapplicable
rules. Its 4.9× gain is specific to long chains. The [first iteration](bench/results/engine-index.json)
shared the Z3 context and indexed blocks, reaching 61.54 ms against
121.16 ms in that run. [Batching the proofs](bench/results/engine.json)
removed most of the remaining difference between six and 54 rules.
Run `node bench/engine.mjs /path/to/prior/build/irforge` after preparing
build/guillotine.bc and building the current engine.

The [Guillotine comparison](bench/results/kernels-library.json) with
`node bench/compare.mjs --library` retained the separate opt and llc steps.
LLVM measured 54.11 ms compile and 25.91 ms runtime. IRForge with the
library measured 56.30 ms and 27.23 ms. All checksums matched. The library
stays optional.

## Direct object emission

`IRFORGE_PIPELINE=direct` keeps the verified module in memory and runs
LLVM's aggressive machine-code generator in the same process. On this
Guillotine input the six-rule chain emitted exactly the same object through
the direct and replace paths (SHA-256
`4c9f78c720eecc97bd52bb12d9aa25e6787fa8b4b5c66955713866235ce4702a`).
Both produced CPU feature warnings from LLVM. The Zig object also produced
a macOS deployment target warning during linking.

`node bench/compare.mjs --direct` rotates four pipelines with 20 samples
per pipeline after warmups. The [raw measurements](bench/results/kernels-direct.json)
are medians in milliseconds below. The C++ oracle and final checksums agreed
on every run. Compile time includes driver startup through object emission.
The runtime loop excludes linking and process startup.

| Pipeline | Compile | Runtime |
| --- | ---: | ---: |
| LLVM opt -O3 and llc -O3 | 35.73 | 25.58 |
| Clang -O3 | 30.86 | 28.48 |
| IRForge and llc -O3 | 36.53 | 25.08 |
| IRForge direct | 20.51 | 26.66 |

The [first three-way run](bench/results/kernels-direct-first.json) also
reduced compile time, from 36.26 to 18.23 ms versus replace. Runtime
ordering flipped even for the two identical objects. Treat those runtime
differences as noise. These are six exported kernels. The full block replay
above was not rerun.
