#!/usr/bin/env bash
set -euo pipefail
: "${1:?pass the Guillotine repository root}"
mkdir -p build
"${ZIG:-zig}" build-obj -Ofast -fllvm --dep verified_ops -Mroot=tests/guillotine.zig \
  -Mverified_ops="$1/src/core/verified_ops.zig" -fno-emit-bin --verbose-llvm-bc="$PWD/build/guillotine.bc"
