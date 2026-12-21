#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${X64_BUN:=bun}"
export X64_BUN
base=build/compute
if [[ ! -d "$base/node_modules/vibelang" ]]; then
  vibe/setup-test.sh --stock "$base"
fi
dir="$base/project"
mkdir -p "$dir"
cp bench/compute/main.ts vibe/fixtures/tsconfig.json "$dir/"
cp vibe/fixtures/words/index.ts "$dir/words.ts"
echo '{"extends":"./tsconfig.json","include":["words.ts"]}' > "$dir/kernel.json"
node bench/compute/emit.mjs "$dir"

case $(uname -s) in
  Darwin) target=x86_64-apple-darwin; arch=(-arch x86_64) ;;
  Linux) target=x86_64-unknown-linux-gnu; arch=(-m64) ;;
  *) exit 1 ;;
esac
cpp=(clang++ -std=c++17 -Wall -Wextra -Werror -O3 -ffp-contract=off bench/compute/main.cpp)
rust=(rustc --edition 2021 -C opt-level=3 bench/compute/main.rs)
"${cpp[@]}" "${arch[@]}" -mssse3 -o "$base/cpp"
"${cpp[@]}" "${arch[@]}" -mssse3 -DVIBE "$dir/channels.S" -o "$base/direct"
"${rust[@]}" --target "$target" -C target-feature=+ssse3 -o "$base/rust"
if [[ $(uname -m) == arm64 ]]; then
  "${ARM_BUN:-bun}" compile --no-script "./$dir/main.ts" --outfile "$base/bun-aot-arm"
  "${cpp[@]}" -arch arm64 -o "$base/cpp-arm"
  "${rust[@]}" --target aarch64-apple-darwin -o "$base/rust-arm"
fi
node vibe/build.mjs "$dir/main.ts" --out "$base/app" > "$base/build.json"
"$X64_BUN" compile --no-script "./$dir/main.ts" --outfile "$base/bun-aot"
file "$base/"{cpp,direct,rust,app,bun-aot}
