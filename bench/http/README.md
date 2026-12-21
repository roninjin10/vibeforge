# Hono server benchmark

This local experiment uses the six-route [Web Frameworks Benchmark v2
scenario](https://github.com/the-benchmarker/web-frameworks/blob/96306d3335c64b9a0d7116263bce26be0a2442ed/SCENARIO.md)
at revision 96306d3. It measures the HTTP loop on a single Apple M4 Mac.
The upstream leaderboard uses different infrastructure and workload selection.

The raw data uses the original server label `irforge` for VibeForge.

## Local measurements

The [108 measurements](samples.jsonl) include 12,460,672 successful timed
requests. All rates below are median requests per second. The JSON columns
measure serialization of 100 records and parsing of 100 incoming records.

| Server | Empty GET | Empty POST | ID to JSON | Serialize | Parse | Upload |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| VibeForge / Hono | 107,965 | 108,441 | 98,292 | 82,429 | 41,026 | 1,379 |
| Bun TS / Hono | 97,607 | 98,679 | 90,723 | 81,484 | 33,974 | 1,254 |
| Bun AOT / Hono | 88,960 | 88,062 | 87,078 | 72,562 | 34,277 | 1,061 |
| Node TS / Hono | 53,576 | 43,226 | 46,652 | 30,084 | 9,918 | 608 |
| Rust / Axum | 116,784 | 106,183 | 102,165 | 66,507 | 8,702 | 1,120 |
| Go / Laravel | 42,560 | 41,806 | 41,428 | 26,409 | 1,160 | 347 |

For the ID route, VibeForge ranged from 68,060 to 133,093 req/s and
Bun source from 81,308 to 145,138 req/s. Their median p99 latencies
were 0.46 and 0.51 ms, respectively, compared with 0.36 ms for Axum.
The variation across rounds makes small differences inconclusive. Axum
had lower median p99 on uploads (15.41 vs 22.59 ms) despite VibeForge's
higher median throughput.

## Alternating JSON comparisons

The six-server trials showed substantial variation. A [follow-up](paired.jsonl)
kept VibeForge and Bun source running on loopback ports 3000 and 3001.
Only one received traffic at a time. Six adjacent pairs ran per route,
alternating which server ran first. Each window again used 16 connections
and two seconds. We repeated the procedure with [direct Bun AOT](paired-aot.jsonl)
on port 3001. The ratio below is the median of the six within-pair
throughput ratios. Ratios above 1 favor VibeForge. The two comparisons
ran separately and have different absolute rates.

| Control | Workload | VibeForge req/s | Control req/s | Median ratio | Ratio range |
| --- | --- | ---: | ---: | ---: | ---: |
| Bun TS | Serialize | 105,109 | 98,431 | 1.044× | 1.02–1.13× |
| Bun TS | Parse | 53,518 | 42,596 | 1.258× | 1.13–1.35× |
| Bun AOT | Serialize | 110,751 | 112,320 | 0.981× | 0.96–1.14× |
| Bun AOT | Parse | 56,772 | 57,370 | 0.984× | 0.94–1.00× |

VibeForge beat Bun source in all 12 adjacent pairs. Against directly
compiled Bun AOT, it was 1.9% slower at serialization and 1.6% slower at
parsing by median paired ratio. It lost all six parsing pairs by varying
amounts. These results are consistent with a benefit from the compiled
Bun path. They provide no evidence of an extra speedup from VibeForge
transforms. No such transform was selected. Across all three experiments,
the client checked 19,998,155 timed responses.

## Implementations

- **VibeForge** compiled the [TypeScript Hono app](https://github.com/the-benchmarker/web-frameworks/blob/96306d3335c64b9a0d7116263bce26be0a2442ed/javascript/hono/app.ts)
  with VibeLang 0.1.0-dev.0, TypeScript 6.0.3 and Hono 5.0.3. Only the listen
  address changed to loopback. The general backend bundled the checked
  JavaScript and produced a Bun AOT executable. Its transform chain was empty.
  The compiler selected the control executable. No agent, native integer
  kernel, SIMD lowering or Z3 proof ran on the application.
- **Bun TS** ran the same app.ts as source on Bun 1.5.0.
  **Bun AOT** used the same Bun binary to compile app.ts directly.
  Compare these two with VibeForge to distinguish packaging from the effect of
  the VibeLang compilation path.
- **Node TS** ran the TypeScript handlers using Node 26.15.1, the Hono
  Node server adapter 2.1.13 and Node's SHA-256 implementation.
- **Rust** used Axum 0.8.9 on a single-thread Tokio runtime, built with
  rustc 1.100.1 in release mode. The upstream standalone Axum app implements
  v1. We used the [v2 Rust handlers](https://github.com/the-benchmarker/web-frameworks/blob/96306d3335c64b9a0d7116263bce26be0a2442ed/rust/laravel/src/routes/web.rs)
  with Axum imports and direct route registration. This measures that
  specific implementation, including its generic JSON value tree.
  Local rust-objcopy failed during debug stripping. The
  optimized binary linked, passed validation and ran all trials.
- **Go** used the upstream [Laravel Go](https://github.com/the-benchmarker/web-frameworks/tree/96306d3335c64b9a0d7116263bce26be0a2442ed/go/laravel)
  server with its bare routes, Go 1.27.4, go.laravel.com 0.4.0 and
  GOMAXPROCS=1. It includes framework validation and middleware.

All servers were x86-64 executables running under Rosetta, one at a time.
There was one server process per test with no clustering or CPU pinning.
Runtime helper threads were allowed. The load generator ran natively on
ARM64 with GOMAXPROCS=4. Client and server share the host. Thermal state,
the client and other processes can limit throughput. Different language
results compare complete stacks, including routing and parsers.

## Method

[run.py](run.py) rotates server and route order between three rounds.
Each server restarts once per round. [load.go](load.go) uses 16 persistent
HTTP/1.1 connections to 127.0.0.1:3000 with one outstanding request each.
Each client warms up for 32 requests per route. Measurement lasts two
seconds per route plus completion of in-flight requests. Latency is the
client round trip. Startup, compilation and fixture generation are excluded.
The measurements omit TLS, databases, authentication and external I/O.

The client exercises an empty GET, an empty POST, an eight-digit ID,
100-record serialization, parsing and summing 100 IDs in approximately
10 KiB of JSON, and a 256 KiB multipart file with SHA-256. Payloads use
the upstream fixtures and cycle through 64 deterministic variants of each
dynamic request. This local client replaces the upstream zrk and Lua driver.
It checks status, response type and body against an independent expected
value before timing. Each measured response must match the checked bytes
for the same input. Four negative cases also run on each server start.
This is a subset of the upstream conformance tests.

## Reproduce on macOS

Use the [VibeLang prerequisites](../../vibe/README.md), Go 1.27, Python 3,
and Cargo with the x86_64-apple-darwin target installed. Set X64_BUN to
the absolute path of Bun 1.5.0 x86-64. The setup script verifies source
files from the pinned revision against [Git object IDs](upstream.txt).
It downloads the x64 Node runtime separately to keep architectures aligned.
Run from the repository root with ports 3000 and 3001 free.

```sh
npm ci
vibe/setup-test.sh --stock
bench/http/setup.sh
cd build/http
GOMAXPROCS=4 python3 ../../bench/http/run.py > samples.jsonl
GOMAXPROCS=4 python3 ../../bench/http/run.py --pair > paired.jsonl
GOMAXPROCS=4 python3 ../../bench/http/run.py --pair-aot > paired-aot.jsonl
python3 ../../bench/http/report.py samples.jsonl results.html paired.jsonl paired-aot.jsonl
```

To reuse an existing test setup, set VIBE_TGZ to its absolute compiler
tarball path. The preparation script expects a fresh output directory.
Set CHECK=1 and ROUNDS=1 for validation only. For longer measurements,
adjust LENGTH, ROUNDS and CONNECTIONS, for example LENGTH=15s.
The report requires all six implementations with the same number of
rounds and connections. It takes the median per route and implementation.
It also displays each run's p50 and p99 latency separately.

## Paired comparison with compiler specialization

We compared two VibeForge builds of the same pinned Hono source on the M4,
both x86-64 under Rosetta. Only the listening port and pass chain differed.
The table shows [six rounds](specialized.jsonl) with 16 keep-alive connections
and two seconds of timed load per server per route, 7,566,312 timed requests
in total. Both servers stayed up. Route order rotated and each pair alternated
which server went first. Throughput is higher-is-better. P99 latency is
lower-is-better. Each column is a median. The paired change takes the median
of six within-round ratios, so it can differ from dividing the two medians.

| Route | Control req/s | Specialized req/s | Paired change | Wins | Control p99 ms | Specialized p99 ms |
|---|---:|---:|---:|---:|---:|---:|
| Empty GET | 78,175 | 73,674 | +5.9% | 4/6 | 0.540 | 0.534 |
| Empty POST | 83,995 | 87,640 | +5.8% | 5/6 | 0.460 | 0.450 |
| ID | 72,119 | 81,217 | +13.2% | 6/6 | 0.561 | 0.486 |
| Serialize | 54,461 | 66,867 | +27.3% | 6/6 | 0.745 | 0.648 |
| Parse | 22,026 | 36,225 | +64.1% | 6/6 | 1.709 | 1.119 |
| Upload | 950 | 921 | −2.1% | 2/6 | 33.798 | 33.733 |

The [first native parser](scalar.jsonl) lost all six parse pairs (median
ratio 0.632). Revalidating recurring layouts with SSE2 reversed that loss.
The final executable grew from 60.66 to 62.36 MB. The test payload varies
IDs but is particularly favorable to stable layouts. Highly variable layouts
can incur the original parser cost. Empty GET results disagree depending on
how the median is computed. Upload has no specialized handler. These runs
had substantial machine noise. Compare within rounds only and avoid ranking
these numbers against the earlier language comparison. No feature is on by
default.

After the standard fixture setup, run from the repository root with X64_BUN
set to the x64 Bun binary.

```sh
node bench/http/check.mjs
node vibe/build.mjs build/http/ts/app.ts --out build/http/full \
  --passes bench/http/full.json --test bench/http/verify.py --incremental http1
sed 's/port: 3000/port: 3001/' build/http/ts/app.ts > build/http/ts/alt.ts
sed 's/app.ts/alt.ts/' build/http/ts/tsconfig.json > build/http/ts/alt.json
node vibe/build.mjs build/http/ts/alt.ts --project build/http/ts/alt.json \
  --state build/http/alt-state --out build/http/control
(cd build/http && GOMAXPROCS=4 python3 -B ../../bench/http/compare.py > comparison.jsonl)
```

The suite exercises upstream positive and negative requests plus duplicate
keys, escaped values, non-integers, query edge cases, response MIME types
and concurrent payloads exceeding the native scheduling slice. The Go
client verifies timed bodies byte for byte.

Use `python3 bench/http/summary.py` from the repository root for text
bars and paired p99 medians. Pass a path to report on a different comparison.
For automated selection, [the offline tuner](../../vibe/README.md#profile-guided-search-outside-ordinary-builds)
uses `profile.py` to check each executable before sampling all six routes.
