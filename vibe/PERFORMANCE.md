# VibeLang build and execution measurements

The reference is IRForge 2919d84. Tests ran on a shared Apple M4 with
Node 26.15.1, Bun 1.5.0 x64, TypeScript 6.0.3, Z3 5.5.0 and Apple Clang 21.
The x86-64 executables ran under Rosetta. Native x86 hardware may rank
these implementations differently.

## Warm builds

[Seven samples per configuration](measurements/build.json) after a warmup,
rotating the order, with a new Node process each time. Wall time includes
startup, checks, any bundling, verification and publication. The harness
checks the published output separately. No agent calls were needed.
Numbers are medians in milliseconds.

| Project | Prior | Default | Incremental | Incremental + direct |
| --- | ---: | ---: | ---: | ---: |
| Stock kernel | 1,627 | 588 | 508 | 239 |
| Effect | 2,623 | 1,400 | 881 | — |
| Effect and Smithers | 3,300 | 1,951 | 1,580 | — |

Default builds still type-check. Incremental builds replay the host's file
observations for pinned projects. Direct mode changes the comparison to the
emitted JavaScript running on Node and omits the Bun executable. Against
the prior stock run, the three modes improved by 2.77×, 3.20× and 6.81×.
These timings describe unchanged inputs. Cold builds and edits that trigger
type checking or new proofs can cost more.

The machine also ran other builds. Some x64 Bun launches stalled for
seconds. The [initial run](measurements/build-first.json) included a
25.1-second Effect replay. The longer comparison includes a 21-second
Smithers baseline. No samples were discarded after warmup.

## Native throughput

The [four TypeScript functions](fixtures/words/index.ts) compile from the
checked project. The harness proves each proposed expression with Z3,
assembles both backends and compares them with equivalent unsigned C
compiled with Clang -O3. All operate on the same in-place buffer. Every
sample checks the full result against C after one pass and after all
passes. The timed portion includes the calls and memory operations.
It excludes startup, compilation, validation and stream I/O.

Each sample processes 8,388,608 words. The [16 MiB test](measurements/vector-ssse3-large.json)
makes two passes over 4,194,304 words. Twelve samples per implementation
rotate the starting order after a warmup. Times are medians in milliseconds.

| Operation | Prior scalar | Packed build's scalar entry | Packed SSSE3 | Clang -O3 | Prior / packed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Reverse bytes | 8.242 | 5.943 | 0.547 | 0.559 | 15.1× |
| Rotate left | 6.043 | 6.663 | 0.522 | 0.598 | 11.6× |
| Scaled address | 5.984 | 5.809 | 0.584 | 0.601 | 10.3× |
| Swap pixel channels | 8.006 | 6.873 | 0.510 | 0.580 | 15.7× |

Most of the gain comes from changing the calling convention. The old
loop calls an external scalar function for each word. Both vector
implementations run a complete loop per call. The packed results are
1.02–1.15× the throughput of Clang on these inputs. This small sample
does not establish a general compiler advantage. Z3 covers expression
rewrites. The machine code, vector lanes and tails are tested separately.

The [16 KiB SSE2](measurements/vector-sse2-small.json) and
[16 KiB SSSE3](measurements/vector-ssse3-small.json) runs use 2,048 passes.
The byte shuffle brings channel swapping from 2.00 to 0.37 ms across those
runs. SSE2 trails Clang on both byte permutations. For short scalar
rotations the synthesized rotate alone was slower on this host, so the
compiler keeps the existing shift sequence in ordinary scalar builds.
A packed build retains the rotate for vector lowering.

### Loop size

An [unroll sweep](measurements/unroll.json) on the small SSSE3 workload
gave the following vector medians in milliseconds. Four blocks per loop
keeps the code compact and gets most of the improvement. Sixteen blocks
improved rotate by another 14% at four times the unrolled body size.
The emitter skips unrolling for large expressions.

| Blocks | Reverse bytes | Rotate | Address | Channels |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0.889 | 0.894 | 0.832 | 0.834 |
| 2 | 0.391 | 0.564 | 0.597 | 0.390 |
| 4 | 0.408 | 0.577 | 0.515 | 0.400 |
| 8 | 0.370 | 0.564 | 0.515 | 0.399 |
| 16 | 0.387 | 0.494 | 0.499 | 0.376 |

## Reproduce

Use the [setup instructions](README.md) and a separate checkout of
2919d84 with npm dependencies installed. Run SSSE3 trials only on a
compatible host. The last two arguments select ISA and buffer size.

```sh
prior=/path/to/prior/vibe
node vibe/bench-build.mjs build/vibe-test "$prior" 7
node vibe/bench-native.mjs build/vibe-test "$prior" 4 sse2 small
node vibe/bench-native.mjs build/vibe-test "$prior" 4 ssse3 small
node vibe/bench-native.mjs build/vibe-test "$prior" 4 ssse3 large
```
