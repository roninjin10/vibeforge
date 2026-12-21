#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
base=build/vibe-demo
if [[ ! -d "$base/node_modules/vibelang" ]]; then
  vibe/setup-test.sh --stock "$base"
fi
mkdir -p "$base/stock"
cp vibe/fixtures/stock/*.ts vibe/fixtures/tsconfig.json "$base/stock/"
node vibe/build.mjs "$base/stock/index.ts" --kernel main --direct \
  --passes vibe/fixtures/passes.json --incremental demo --out build/add7 > "$base/report.json"
build/add7 35
