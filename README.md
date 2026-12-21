# IRForge

IRForge searches for small, verified LLVM IR optimizations. The C++20 engine
parses LLVM assembly or bitcode, checks an ordered chain of equations in Z3
and applies the proven rewrites. A Smithers workflow reuses completed steps,
compares the result with LLVM -O3 and gives an agent the next experiment.
The default chain is empty. [Guillotine measurements](BENCHMARK.md) explain why.

## VibeLang applications

The [VibeLang compiler](vibe/README.md) runs whole-project Fable searches
with Smithers. It emits x86-64 assembly directly for pure int32 kernels
and uses Bun AOT for general VibeLang, Effect and Smithers applications.
The [Hono HTTP benchmark](bench/http/README.md) compares the general
backend with TypeScript on Bun and Node, direct Bun AOT, Rust and Go.

## Build and test

Use LLVM 23 with shared libraries, Z3 headers and library, C++20, Make,
Node 22.19+ and npm. Tested on Apple Silicon with Homebrew LLVM 23.1.7,
Z3 5.5.0 and Node 24.22.3. Run commands from this checkout.

```sh
# macOS
brew install llvm z3
export SDKROOT="$(xcrun --show-sdk-path)"
export PATH="$(brew --prefix llvm)/bin:$PATH"
npm ci
make -j3
make test
npm run demo
```

Set LLVM_CONFIG and Z3_PREFIX when Make cannot find the intended installs.
Clean and rebuild when changing LLVM. Only load the plugin into a matching
LLVM build. The demo uses a deterministic agent with three rounds. It removes
an add, tries a false rule that produces a counterexample, then rewrites the
chain to eliminate two XORs. Run it again to see zero executed actions.

## Using the optimizer

```sh
# Use only the verified chain as the IR optimizer.
export IRFORGE_CHAIN="$PWD/examples/basic.chain"
bin/opt -passes=irforge -S examples/mix.ll -o build/mix.ll
# Or run the chain at the start of LLVM's ordinary pipeline.
bin/opt -O3 examples/mix.ll -o build/mix.bc
bin/clang -O3 -c examples/mix.ll -o build/mix.o
# The standalone binary accepts text or bitcode, including stdin.
build/irforge examples/mix.ll "$(cat examples/basic.chain)"
unset IRFORGE_CHAIN
```

The opt and clang wrappers forward their arguments to the tools found by
llvm-config. Without IRFORGE_CHAIN they run stock LLVM. To load the plugin
directly, use `-load-pass-plugin=/path/to/build/IRForge.so` in opt or
`-fpass-plugin=/path/to/build/IRForge.so` in Clang. Choose either the named
pass or a default optimization pipeline to avoid applying the chain twice.

### Zig, Rust and other frontends

These object builds use the compiler's frontend, then external LLVM for
optimization and code generation. They do not replace an embedded libLLVM,
intercept every cargo or zig build invocation, or implement a linker. Match
the target and ABI and use the normal toolchain to link its runtime libraries.
The helpers target native builds. Zig 0.17.1 and rustc 1.100.1 were tested.

```sh
export IRFORGE_CHAIN="$PWD/library/or-zero.chain"
bin/irforge-obj zig kernel.zig build/zig.o
bin/irforge-obj rust kernel.rs build/rust.o
bin/irforge-obj ir frontend.bc build/other.o
# Replace the IR optimizer for any of these three modes. Keep llc for codegen.
IRFORGE_PIPELINE=replace bin/irforge-obj zig kernel.zig build/replace.o
IRFORGE_PIPELINE=llvm bin/irforge-obj zig kernel.zig build/control.o
# Keep the verified module in memory through LLVM object emission.
IRFORGE_PIPELINE=direct bin/irforge-obj zig kernel.zig build/direct.o
# Single-driver Clang -O3 control without the plugin.
IRFORGE_PIPELINE=clang bin/irforge-obj ir frontend.bc build/clang.o
tests/frontends.sh
unset IRFORGE_CHAIN
```

For a different frontend, export **unoptimized** LLVM IR. Zig uses
`--verbose-llvm-bc` with `-fllvm`. Rust uses `-Cno-prepopulate-passes`
and a single codegen unit. Running a second optimization pipeline on
already optimized Zig output can change behavior. For the full Guillotine
benchmark we replay Zig's frontend invocation, then supply the compiled
object to its existing `-Dbench-blocks-object` build option.

## Search

```sh
node forge.mjs --chain library/identities.chain examples/mix.ll
node forge.mjs --agent examples/propose.mjs --rounds 3 examples/mix.ll
# Opt in to sending IR excerpts and feedback to a configured Gemini Neon CLI.
node forge.mjs --agent bin/neon --rounds 3 examples/mix.ll
```

Each agent reads JSON on stdin and returns a JSON array of equations on
stdout. It proposes the whole chain so it can delete, edit and reorder rules.
The [Neon prompt](neon.md) supplies constraints and feedback. The runner
counts extra SSA definitions per opcode in matching functions compared
with LLVM -O3 and ranks the supported operations. It sends up to six IR
comparisons, samples, the current winner and three recent outcomes.
This heuristic can miss renamed or inlined functions and cannot attribute
a speedup to a specific pass. Only run trusted agent and benchmark programs.
The proposal format is data. The engine never compiles code from a proposal.

Smithers stores action inputs and results in `.irforge/engine.db`. Rerunning
the same command reconstructs the search from completed actions. Increase
`--rounds` to extend it. Each module and rule is keyed by its input bytes,
so a changed source or middle rule only invalidates affected work. Delete
published outputs and rerun to restore them. Use separate `--state DIR`
values for concurrent searches. Change `--trial ID` to resample timings or
agent calls, including after external model, hardware or tool changes.
The workflow retains local IR and feedback. Keep this directory private.

Outputs include numbered LLVM modules, `winner.chain` and `report.json`.
The exploration workflow is for focused input modules and buffers up to
128 MiB of output per subprocess. Use the native plugin and the full benchmark
script for large builds. Without a benchmark the search minimizes instruction
count, a screening metric that says nothing about execution speed.

### Time both compilation and execution

```sh
bench/prepare.sh /path/to/guillotine
node bench/compare.mjs
node forge.mjs --state .irforge/kernels --pipeline replace --agent examples/library.mjs --rounds 6 \
  --benchmark bench/kernels.mjs build/guillotine.bc
# Replace examples/library.mjs with bin/neon for model-guided search.
bench/full.sh /path/to/guillotine library/or-zero.chain
```

The object driver defaults to extend mode using Clang -O3. Replacement mode
uses the verified chain alone for IR optimization. LLVM control mode runs
opt -O3. The latter two share llc -O3 for code generation. The Smithers
option `--pipeline replace` selects replacement mode for the kernel benchmark
and informs the agent. The LLVM gap analysis always uses stock opt -O3.

The kernel benchmark checks 100,000 seeded inputs, then times four million
iterations of compiled functions. The full benchmark requires Zig, Rust,
Cargo and Python 3 plus Guillotine's normal build dependencies. It compiles
the same raw bitcode three times per arm and replays an offline synthetic
block. It leaves build logs and replay results in a new build/full.* directory.

A benchmark executable receives JSON with files, hashes and the proposed
chain. It must independently check correctness, then print JSON such as
`{"correct":true,"compileMs":31,"runtimeMs":4.2,"checksum":"123"}`.
Include a checksum for cross-candidate comparisons. The runner keeps a
candidate only if one median improves and the other does not regress.
Mixed outcomes stay in history with their break-even execution count.
Inspect samples and repeat on held-out workloads before promoting any rule.
There is no automatic change to the default library.

## What is proved

A line like `i32 (xor (xor x y) y) = (xor x (xor y y)) = x` is a chain of
universal bit-vector equalities. Z3 must report UNSAT for each negated
equality. SAT, timeout, unknown and malformed equations fail closed.
Only the first and last terms participate in matching and replacement.
The C++ engine checks LLVM structural validity before and after changes.

Supported terms are scalar i1 through i256, unsigned decimal literals,
single lowercase variables and unflagged binary add, sub, mul, xor, and,
or. Each rule scans once in order. Operands match in order. Strict
operators propagate poison. A variable used once on each side consumes a
single choice on both sides. Repeated or removed variables require LLVM's
definedness analysis to exclude undef and poison. Flagged arithmetic,
shifts, memory, control flow and floating point are outside the rule language.
Only unused nodes matched by the pattern are deleted.

The proof covers the equations under these conditions. The matcher, IR
builder, LLVM analyses, Z3 and code generator remain trusted. There is no
end-to-end formal proof of the compiler, the application or runtime speed.
