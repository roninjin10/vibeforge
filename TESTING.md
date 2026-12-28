# Testing VibeForge

Run `npm ci` from the repository root with Node 22.19+ and npm. The
following suites run locally without an agent or private repositories.

| What you want to test | Command | Additional tools |
| --- | --- | --- |
| TypeScript projects, CLI errors, Effect and HTTP rewrites | `node --test vibe/vanilla.test.mjs vibe/cli.test.mjs vibe/specializations.test.mjs` | None |
| All the above, caching, native execution and proofs | `npm test` | Clang, Clang++, Z3, `file` and x86-64 execution |
| A real TypeScript application, from source to executable | `npm run test:vanilla` | x64 Bun 1.5+ and `file` |
| Native reductions with sanitizers | `SANITIZE=1 node --test vibe/reduce.test.mjs` | Clang++ with sanitizer runtimes and x86-64 execution |

On Apple Silicon use Rosetta and [set X64_BUN](examples/vanilla/README.md#apple-silicon)
for application builds. Run both `npm test` and `npm run test:vanilla`
when changing the compiler. The second command runs separately so the
first can run without Bun.

## Check your own program

Start with `--check` to find type and configuration errors. To exercise a
CLI, use `--cases` for repeatable inputs and `--test` for expected results.
Try both on the [sample project](examples/vanilla/README.md).

```sh
mkdir -p build
cat > build/verify-cart <<'SH'
#!/bin/sh
set -eu
actual=$("$1")
test "$actual" = 'Total: $42.00'
SH
chmod +x build/verify-cart
node vibe/build.mjs examples/vanilla/src/main.ts --out build/cart \
  --cases examples/vanilla/cases.json --test ./build/verify-cart
```

- Each case is an array of string arguments. `[[]]` runs once without
  arguments. `[]` checks no inputs. The original JS must exit successfully.
  Each executable must match its exit status, stdout and stderr.
- The suite receives the absolute path to the executable as its first
  argument. It runs in the directory containing the selected tsconfig.
  Exit nonzero to reject a candidate. For a server, start it on a free
  port, wait for readiness, check responses and always stop it on exit.
- Builds may execute the application several times. Use isolated fixtures
  and deterministic output. A differential check can miss a bug shared by
  the reference and the executable. Keep expected results in the suite.
- Passing examples provide evidence for those inputs. Z3 proves equivalence
  only for supported [integer expressions](vibe/README.md#native-expression-contract).
  It does not verify an entire application.

## Add a regression test

Use a temporary project in [vanilla.test.mjs](vibe/vanilla.test.mjs) for
resolution or emit bugs. Assert the generated import or diagnostic code.
For an incremental bug, build twice, confirm reuse, edit just one input,
then check both invalidation and the new result.

Use [integration/vanilla.test.mjs](vibe/integration/vanilla.test.mjs) for
packaging or execution bugs. It copies the sample outside the compiler
checkout, invokes the CLI and runs the binary. It also verifies that a
failed check or test suite leaves the previous executable and report intact.

For an optimization, add a case that benefits and a nearby case where it
must decline. See [specializations.test.mjs](vibe/specializations.test.mjs)
for synchronous Effect programs and request dispatch. Measure speed only
after checking correctness with the same inputs.

## Optional VibeLang and server checks

- `npm run demo` fetches the public VibeLang fixture and builds an integer
  function with the direct backend. It needs Git, Clang and Z3.
- For resident compiler checks, run `vibe/setup-test.sh --stock` in a fresh
  checkout, then `node vibe/session-check.mjs build/vibe-test`.
- The [full plugin suite](vibe/README.md#reproduce-the-three-examples)
  uses `vibe/setup-test.sh` followed by `npm run test:vibe:integration`.
  It requires access to the private Effect and Smithers plugins.
- After [preparing the Hono fixture](bench/http/README.md#reproduce-on-macos),
  run `node bench/http/check.mjs` to check which rewrites are accepted.
  To exercise live requests, keep port 3000 free and run the following
  from the repository root with `X64_BUN` set.

```sh
node vibe/build.mjs build/http/ts/app.ts --out build/http/test-server \
  --passes bench/http/full.json --test bench/http/verify.py
```

## Check proof and cache behavior

The [instruction search tests](vibe/vector.test.mjs) ask Z3 to prove the proposed rewrites. One candidate agrees on the sampled inputs but fails for `613`. The test checks that the solver finds that counterexample. Run `z3 --version` before starting the tests. If the assertion reports `spawn z3 ENOENT`, install Z3 on your PATH or set `VIBE_Z3` to the executable path. Rerun `node --test vibe/vector.test.mjs` from the repository root.

The [cache history tests](vibe/history.test.mjs) compare a sequence of builds with a model of the saved results. When changing these tests, update the linked guides in the same change.
