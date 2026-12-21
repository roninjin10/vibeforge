#!/usr/bin/env bash
# Prepare a separate workspace for the pinned Web Frameworks Benchmark.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
ref=96306d3335c64b9a0d7116263bce26be0a2442ed
base=${1:-"$repo/build/http"}
package=${VIBE_TGZ:-"$repo/build/vibe-test/vibelang-0.1.0-dev.0.tgz"}
: "${X64_BUN:?Set X64_BUN to the absolute path of x86-64 Bun 1.5.0}"
if [[ ! -f $package ]]; then echo "Run vibe/setup-test.sh first" >&2; exit 1; fi
if [[ -e $base ]]; then echo "Use a fresh directory" >&2; exit 1; fi
mkdir -p "$base"
cd "$base"
base=$PWD
while read -r hash path; do
    mkdir -p "$(dirname "$path")"
    curl --retry 3 -fsSL "https://raw.githubusercontent.com/the-benchmarker/web-frameworks/$ref/$path" -o "$path"
    test "$(git hash-object --no-filters "$path")" = "$hash"
done < "$here/upstream.txt"

mkdir ts tools
printf '%s\n' '{"private":true,"type":"module"}' >ts/package.json
printf '%s\n' '{"private":true}' >tools/package.json
npm install --prefix tools --force --ignore-scripts --no-fund --no-audit node-darwin-x64@26.15.1
npm install --prefix ts --save-exact --ignore-scripts --no-fund --no-audit \
    hono@5.0.3 @types/bun@1.5.0 @hono/node-server@2.1.13 "$package"
sed "s/port: 3000/hostname: '127.0.0.1', port: 3000/" javascript/hono/app.ts >ts/app.ts
cp "$here/tsconfig.json" ts/
node "$here/node-adapter.mjs"
node "$repo/vibe/build.mjs" "$base/ts/app.ts" --out "$base/irforge-server" >build.log
"$X64_BUN" compile --no-script ./ts/app.ts --outfile "$base/bun-server"

bash "$here/axum.sh"
cp "$here/axum.lock" axum/Cargo.lock
(cd axum && cargo build --release --locked --target x86_64-apple-darwin)
cp "$here/laravel.sum" go/laravel/go.sum
(
  cd go/laravel
  go mod edit -go=1.27.0
  GOARCH=amd64 CGO_ENABLED=0 go build -mod=mod -o "$base/go-server" .
)
go build -o load "$here/load.go"
go build -ldflags "-X main.addr=127.0.0.1:3001" -o load-alt "$here/load.go"
file irforge-server bun-server tools/node_modules/node-darwin-x64/bin/node \
    axum/target/x86_64-apple-darwin/release/server go-server load
