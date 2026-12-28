# VibeLang to x86-64

For [plain TypeScript](../examples/vanilla/README.md), VibeForge uses its
pinned TypeScript frontend. Projects with a local VibeLang compiler use
that compiler and its selected plugins. Both paths produce a checked
TypeScript program and one compilation record containing sources, emitted
modules, options, plugin names and the entry point. This lets Fable see
cross-file calls and the code produced by syntax plugins. Type declarations
and dependency implementations in node_modules stay out of the prompt.
Bun resolves npm dependencies when bundling the emitted code.

The target is x86-64. Choose the backend explicitly.

| Mode | What runs | Correctness boundary |
| --- | --- | --- |
| Default | [Bun AOT](https://bun.com/docs/compiler/aot) compiles the bundled application into a standalone executable with its runtime. | VibeLang and TypeScript diagnostics, plus supplied differential cases and suite. |
| `--kernel main` | VibeForge lowers an exported pure integer function, emits x86-64 assembly and links a small C argument driver. No Bun runtime in the output. | Z3 checks expression equivalence. The executable also runs against the original JS implementation. |

Both modes produce a Bun AOT control by default. The direct backend
uses Clang as the assembler and linker driver. The compiler itself
is a Node/Effect program coordinated by Smithers. General applications still
depend on Bun's code generator. Arbitrary TypeScript, objects, allocation,
async execution, Effect and durable workflows do not yet have a separate
VibeForge runtime or general native lowering.

## Quick native builds and bulk processing

For pure int32 exports, `--direct` executes the emitted JavaScript under
Node as the reference and skips the Bun bundle and AOT control. This
requires modules that Node can load directly. The report sets `baseline`
to null. Keep the default mode when measuring against Bun.

With the test project installed as described below, try the packed pixel
conversion in [words/index.ts](fixtures/words/index.ts).

```sh
cp -R vibe/fixtures/words build/vibe-test/
cp vibe/fixtures/tsconfig.json build/vibe-test/words/
node vibe/build.mjs build/vibe-test/words/index.ts --kernel channels \
  --direct --incremental fixture-v1 --map --out build/pixels
build/pixels 1122867
printf '\063\042\021\000' | build/pixels --binary | od -An -tx1
```

The text result is 3351057. The packed result is `11 22 33 00`.
`--map` adds a `--binary` stdin/stdout interface for a stream of
little-endian 32-bit words. An incomplete final word exits with status 2.
The executable processes four words per SSE2 vector and handles the final
one to three scalars separately. Add `--ssse3` only for targets supporting
SSSE3. It enables PSHUFB when the entire operation is a recognized byte
permutation. There is no CPU dispatch. Variable shifts and expressions
exceeding the vector register budget require scalar mode.

The build compares packed and text output against JavaScript. The ordinary
`--bench` option times text commands including startup. Use the
[throughput benchmark](PERFORMANCE.md) to measure in-memory processing.

## Run the public example

Run `npm ci && npm run demo` from the repository root. The demo fetches the
pinned public VibeLang compiler into `build/vibe-demo`, compiles the
[two-file example](fixtures/stock/index.ts) with the [verified chain](fixtures/passes.json)
and runs `build/add7 35`. It works without a model or Bun.
Use `vibe/setup-test.sh --stock` for a standalone public compiler fixture
in `build/vibe-test`.

## Reproduce the three examples

The full integration suite below also needs access to two private plugin
repositories, vibelang-effect and vibelang-smithers. Use a fresh directory
if you previously ran the stock-only setup.

Run from the VibeForge root. Use Node 26.15.1, npm, Clang, Z3, the file utility
and an x64 build of Bun 1.5.0 or compatible. On Apple Silicon, use Rosetta
and set X64_BUN to the absolute path of an x64 Bun binary. On an x86-64
host it defaults to bun on PATH. macOS was exercised. The ELF path is
available for Linux and has not been tested on this machine.

```sh
npm ci
npm run test:vibe
vibe/setup-test.sh
npm run test:vibe:integration

cp -R vibe/fixtures/stock build/vibe-test/
cp vibe/fixtures/tsconfig.json build/vibe-test/stock/
node vibe/build.mjs build/vibe-test/stock/index.ts --kernel main \
  --passes vibe/fixtures/passes.json --bench --out build/add7
build/add7 35 2147483647
```

The results are 42 and -2147483642. The [setup script](setup-test.sh)
pins development revisions of VibeLang, vibelang-effect and vibelang-smithers.
It needs GitHub access to these repositories. The modular compiler exposes
internal project APIs that the legacy vibelang 0.0.x package lacks.
The test project has its own Smithers rc.23 packages, separate from the
compiler workflow's rc.28. Keep the project's package.json in ESM mode.

For projects using VibeLang syntax, install the matching compiler and plugins
in the project, then run the following command from VibeForge.

```sh
node vibe/build.mjs path/to/app/src/index.vibe \
  --project path/to/app/tsconfig.json --out build/app \
  --cases vibe/fixtures/cases.json --bench
```

The nearest ancestor tsconfig.json is used by default. The executable
and adjacent .json report include the selected build and its evidence.
See the [Effect](fixtures/effect/index.vibe) and
[Smithers](fixtures/smithers/index.vibe) samples. The backend can consume other
project-selected syntax if it lowers through the same APIs to a Bun-bundleable
application. Check imports, dynamic dependencies, file assets and runtime
assumptions for each project. See [testing](../TESTING.md) for coverage.

## Agent loop

```sh
node vibe/build.mjs build/vibe-test/stock/index.ts --out build/search \
  --kernel main --agent fable --rounds 2 --bench
```

This opts in to sending project code and compilation feedback to the
configured Claude CLI. The Fable alias is resolved by that CLI. Model tools
are disabled. The report records the actual model returned. Read the
[prompt](fable.md) before using confidential inputs. To use another trusted
agent, pass its executable path. It receives JSON on stdin and writes a JSON
array on stdout. The current chain, control measurements, program and recent
failures let it replace, delete, add or reorder passes. An empty seed is the
default. Use `--passes FILE` for a fixed chain, including offline replay.

* An expr pass replaces the complete numeric expression. Each nontrivial
  change must prove equal to its predecessor for every int32 input. A
  rejected step leaves the incumbent alone. The solver can return a concrete
  counterexample. [Two-pass example](fixtures/passes.json).
* The trim and minify passes change Bun compilation options. They require
  nonempty cases. Their correctness is tested, not formally established.
* An edit pass can change a unique substring of an emitted JS module. This
  permits more speculative changes across files, including changes that the
  int32 solver cannot describe. It requires all of `--allow-tested`,
  `--cases FILE` and `--test EXECUTABLE`. A suite receives the absolute
  candidate path as its only argument and must exit zero. Run this mode only
  in an isolated environment for code you trust. The application and supplied
  suite run with the compiler user's permissions. This is not a sandbox.

Cases are arrays of argument arrays, e.g. `[[],["--count","4"]]`. The
original bundle must exit successfully. Every candidate must match its exit
status, stdout and stderr exactly. The suite should check state transitions,
retries and side effects. Replays and benchmarks execute the program multiple
times. Use disposable state. Empty cases mean that a general control build
only receives compiler checks unless a suite is provided.

## Optimization policy and caching

Proposals compete on executable size, then static instruction cost or measured
runtime at equal size. A shorter proof chain for an identical artifact can win.
With `--bench`, a measured runtime regression blocks promotion. The runner
takes the median of five timed batches after one warmup. Runtime includes
process startup. Backend compile time is reported separately and does not
include frontend checks, proofs, bundling or model inference. Total elapsed
time is recorded. A cache hit reports the original construction cost.
Use fresh trials and realistic held-out workloads before drawing conclusions.

Smithers persists proofs, edits, proposals, backend receipts and timed runs
under `.irforge/vibe` beside the project config, or `--state DIR`.
An inconclusive solver run, such as a timeout, is not kept. The next build
tries that proof again.
Artifacts are content-addressed and checked on reuse. Restart with the same
command or increase the round count. Use `--trial ID` for fresh agent and
benchmark samples. By default the frontend checks the current program and rebundles
dependencies on every invocation. This avoids stale plugin or npm inputs.
An unchanged bundle, assembly fragment or proof obligation can reuse a
completed step. Supplied correctness cases and suites run again on every build.
Use separate state directories for concurrent jobs.

## Incremental builds

Smithers runs every new action. The last successful build also keeps a
checksummed receipt index under the trusted state directory. A full hit
bypasses Smithers startup. A partial hit consults the durable database for
missing steps. Reports separate index hits (`cache.replayed`) from actions
that actually ran (`cache.executed`). Clearing the index is safe.

Add `--incremental TOOLCHAIN_ID` for deterministic projects with pinned
tooling. This also caches the checked compilation object. The compiler
replays the TypeScript host's reads, failed lookups, directory globs and
realpath queries. It checks language config files, plugin entry files and
source package scopes. A mismatch triggers a fresh check. Inspect
`frontend.reused` in the report. Bundling, artifact verification, differential
cases and the supplied test command still run on every invocation.

The ID is your assertion that any remaining inputs are unchanged. Include
the installed dependency lock digest and any environment or additional
files plugins read outside the compiler host. Change the ID when those
inputs or transitive plugin implementations change. Omit this option for
impure plugins or untracked inputs. Only use your own trusted cache.
Run `node vibe/bench-build.mjs build/vibe-test /path/to/prior/vibe` to
compare process wall times with a prior checkout that has dependencies installed.

## Native expression contract

The CLI accepts decimal signed int32 arguments and prints one signed int32
result per line. The selected export must have one number parameter and a
single return expression. Local function calls can be inlined across files.
Unsupported code such as initialization side effects, division and arbitrary
library calls fails closed. Use the general mode for the complete program.

Expression trees contain signed int32 constants, the variable `"x"`, or
`[operator, left, right]`. Operations are add, sub, mul, and, or, xor, shl,
shr, ushr and rol (rotate left). The unary form `["bswap", expr]` reverses
the order of four bytes. Shifts and rotates mask counts to five bits. The frontend requires explicit
narrowing where JavaScript number semantics would otherwise differ. Mul in
the rewrite language is modular multiplication. Ordinary JavaScript
multiplication is outside the direct frontend.

The backend also searches for cheaper affine expressions, masks, rotations
and byte permutations. Sample outputs only identify candidates. Z3 checks
each selected rewrite and nontrivial built-in expression simplification
against the prior expression for all int32 inputs. The report records a
successful synthesized replacement under `winner.optimization`.
The TypeScript-to-expression mapping, x86 instruction selection, register
allocation, assembler and runtime still need independent checks. The tests
include actual x86 execution, register pressure, overflows, signed and unsigned
shifts, malformed expressions, solver failure and a counterexample missed by
the sample inputs. These checks do not constitute an end-to-end compiler proof.

## First measurements

The [two live Fable runs](results.json) were recorded on an Apple M4 running
x86-64 binaries through Rosetta with Bun 1.5.0, Node 26.15.1 and Z3 5.5.0.
Fable 5.1 wrote the native backend and its unit tests. The installed CLI
selected Fable 5.2 for both rounds of each optimization search.

| Example | Bun AOT control | Selected executable | What changed |
| --- | ---: | ---: | --- |
| Two-file int32 function | 59,006,546 B | 8,584 B | Fable cancelled the two XORs and the direct backend emitted mov, add, ret for the function. |
| Effect and Smithers | 75,353,394 B | 71,175,890 B | Fable selected Bun trim and minify. The result remained [42,42]. |

For the small kernel, the control backend took 168 ms and direct assembly
plus linking took 56 ms. The median batch over 524 arguments, including
startup and printing, took 111 ms and 20 ms respectively. The entire cold
two-round search took 11.19 seconds and the repeat took 0.99 seconds.
These results mainly measure the cost of carrying and starting a runtime
for a tiny function. Both native candidates were 8,584 bytes. The savings
against Bun cannot be attributed to the XOR simplification alone. The
Smithers search measured size only. Neither result establishes a general
speed advantage over Bun.

## Resident compiler

For a trusted project with pinned dependencies, run the build command with
`--incremental TOOLCHAIN_ID --serve`. Send one JSON line at a time to stdin.
Each build replies with one report or an error. EOF or `{"action":"close"}`
disposes the session. No port is opened.

* `{"action":"build"}` keeps tool detection, unchanged TypeScript parse
  trees and Smithers workers resident. It still checks inputs, rebundles
  and runs the requested correctness checks. A changed source triggers
  full diagnostics. For direct kernels, function summaries are keyed by
  the declaration, resolved callees and input signedness. A changed
  callee invalidates callers. The final executable is linked as a unit.
* `{"action":"ensure"}` checks the frontend inputs and published artifact
  digests against this process's last validated build. An unchanged result
  returns `ensured: true` without bundling or executing the program. This
  requires immutable dependencies and tools for the session, including all
  external assets, plugins, environment inputs and Bun package resolution.
  Restart after changing these. Explicit suites, cases, benchmarks or agent
  searches require `build`. Failed builds leave the last good binary intact.

`--proof-cache PATH` shares successful int32 checks between trusted projects.
The key includes both expressions, the proof checker source and solver version.
Keep this directory private. A bad or missing checksum triggers normal lookup.
Only deterministic compiler work belongs on the development path. Agent
searches remain opt-in.

Run `node vibe/session-check.mjs build/vibe-test` to exercise cache reuse,
edits, failed diagnostics, restoration, artifact damage and cross-state
proof reuse. On an M4 the six [warm round trips](measurements/session.json)
for the stock direct example had medians of 214 ms for a fresh CLI,
56 ms for a resident build and 4.6 ms for ensure. The last measurement is
only a freshness check. Each run verified the produced executable separately.

### Closed synchronous Effect applications

The opt-in `effects` pass runs after plugin projection. It checks the entire
single-module program, lowers numeric `gen` helpers consumed by `runSync`,
threads a statically provided numeric service as an argument, and removes
the Effect imports. A generator may yield successes and read one service.
Exports, other imports, unknown calls, escaping effects and unsupported
control flow reject the proposal. This is a structural restriction with
differential testing, without a formal JS or Effect semantics proof.

```sh
cp -R vibe/fixtures/hot build/vibe-test/hot
node vibe/build.mjs build/vibe-test/hot/index.vibe --out build/hot \
  --passes vibe/fixtures/hot/passes.json --cases vibe/fixtures/cases.json --bench
```

On a 50,000-call numeric service loop, [ten alternating process
runs](measurements/effects.json) on M4 under Rosetta gave 481 ms median
for the original AOT executable and 182 ms specialized, startup included.
Every process printed -544692296. The output fell from 67.1 to 58.5 MB.
The per-artifact compileMs measures only the final backend invocation.
A verified build still compiles and runs the control on a cold cache.

### Hono specialization and native execution

Pass `{"kind":"http","features":["routes","encode","decode"]}` with an
executable `--test` suite. Each requested feature must match. These are
experimental rules for a single-module Hono 5 server with direct registrations,
no middleware, unmodified builtins and no dynamic changes to the router.
Use the pinned dependencies in [the benchmark](../bench/http/README.md).
The matcher checks the handler AST including input guards. It supports
different paths, decimal ID widths, seed widths, repetition counts and
numeric bounds within the supported templates. Other handlers stay on Hono.

* `routes` builds a dispatcher for empty 200 responses and validated IDs.
* `encode` writes one JSON row and repeats it for plain, validated lowercase
  seeds. Unusual methods, escaped values and extra parameters fall through.
* `decode` embeds a C++17 x86-64 projection in the executable. Bun loads it
  from a private temporary directory at startup, then removes the file.
  This needs clang++, Z3, Bun FFI and a temp volume permitting native loads.
  One borrowed buffer call handles typical requests. Above 64 KiB the
  event loop resumes the native scanner in slices using 160 bytes of
  request-local state. Bun still owns HTTP, scheduling and the full input.
  The scanner projects bounded integer IDs without creating an object graph.
  One worker-local SSE2 layout (roughly 65 KiB) rechecks every byte and reads
  fresh IDs on a match. Unsupported syntax or bounds use the JS parser on the
  original bytes. No request pointers survive a call.

`SANITIZE=1 node --test vibe/reduce.test.mjs` runs the scalar, streaming,
SIMD and JS comparisons with address and undefined behavior sanitizers.
`node bench/http/check.mjs` exercises the matching and rejection rules.
Z3 proves the [local range and arithmetic lemmas](reduce.smt2) for decode.
The correspondence to C++, the JS rewrite and application equivalence
remain test-based. Treat compiler caches and the test suite as trusted.

### Profile-guided search outside ordinary builds

`tune.mjs` runs one search cycle unless given `--watch` (repeat after
60 seconds until stopped). It starts at the empty chain, builds and checks
the unchanged control and each candidate, and publishes only pass JSON.
Use a dedicated state directory per project and one writer. After preparing
the hot fixture or HTTP benchmark, run either example.

```sh
node vibe/tune.mjs build/vibe-test/hot/index.vibe --state build/tune-hot \
  --family effects --cases vibe/fixtures/cases.json --runner vibe/fixtures/hot/run.mjs \
  --pairs 5 --incremental pinned

(cd build/http && GOMAXPROCS=4 node ../../vibe/tune.mjs ts/app.ts \
  --state ../tune-http --family http --test ../../bench/http/verify.py \
  --runner ../../bench/http/profile.py --epochs 2 --pairs 5 --incremental http1)
```

* The runner receives the executable path and prints a nonempty JSON
  object of positive rates. Every rate uses higher-is-better units. A
  sample pair alternates which executable goes first. Use an idle host
  and a representative input distribution. Keep suites and runners trusted.
* Smithers persists proposals and build steps. The tuner takes fresh
  measurements per cycle. Compile cost sums median backend times from
  three emits per artifact, including separate C++ compilation for decode.
  Wall times include verification and can reuse the control across candidates.
  For standalone measurements use `--backend-samples 3 --trial NAME` with
  a new trial name to force new samples.
* The default proposer searches combinations of registered passes. It tries
  a joint server profile first, then uses the measured ratios to narrow the
  features. Up to seven distinct HTTP combinations are possible. The
  Effect family currently has one candidate. Optional `--agent fable` sends
  option lists and score history to the Claude CLI for selection. An
  executable agent may also return a zero-based JSON index. Neither can
  insert arbitrary code into this search. New compiler rules still require
  implementation, review and tests.
* The initial policy requires wins in at least two thirds of pairs, no
  median rate loss over 5%, at most 50% extra backend time and at most 10%
  size growth. The geometric mean of per-metric median ratios must exceed
  or equal 1.05 after dividing by the growth factors for compile time and
  bytes raised to 0.15 and 0.1 respectively. Shrinking either cost adds
  no bonus. These thresholds are engineering choices, not confidence bounds.
* Inspect `history.json` and supply `--passes STATE/passes.json` to the
  builder with the same verification options. Every build rematches the
  program. A completed cycle can demote a previous winner to `[]` on
  regression. Failed search or profiling leaves the last selection intact.
  An explicit pass file can go stale after a project edit. Revalidate it
  before deployment. No tuning or model invocation runs on normal builds.

The [five-pair Effect trial](measurements/tune-effects.json) selected the
specialization with a 2.24x median process-rate ratio. Backend medians
were 823 ms and 323 ms. The CLI compared original and transformed behavior
and the benchmark adapter checked the expected result on every run.

The [two-epoch HTTP smoke run](measurements/tune-http.json) used three
one-second pairs per route. It selected all three features and rejected the
JSON-only variant. Backend cost rose from 459 ms to 544 ms (460 ms AOT plus
83 ms native, rounded independently). Other builds were running during
these tuner checks. For throughput, prefer the six paired rounds in the
[server benchmark](../bench/http/README.md#paired-comparison-with-compiler-specialization).

## Check proof and cache behavior

The [instruction search tests](vector.test.mjs) ask Z3 to prove the proposed rewrites. One candidate agrees on the sampled inputs but fails for `613`. The test checks that the solver finds that counterexample. A failed rewrite assertion includes the reason returned by `prove`. If Z3 could not start, [check the executable path](../TESTING.md#check-proof-and-cache-behavior) before investigating the rewrite.

The [cache history tests](history.test.mjs) compare a sequence of builds with a model of the saved results. When changing these tests, update the linked guides in the same change.
