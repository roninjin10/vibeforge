#!/usr/bin/env bash
# Isolate the fixture project's Smithers runtime from VibeForge's own version.
set -euo pipefail
stock=false
if [[ ${1:-} == --stock ]]; then stock=true; shift; fi
base=${1:-build/vibe-test}
if [[ -e "$base" ]]; then echo "Choose an unused test directory: $base already exists" >&2; exit 1; fi
mkdir -p -- "$(dirname -- "$base")"
# Claim a new directory exclusively before registering cleanup.
mkdir -- "$base"
cd -- "$base"
created=$PWD
complete=false
# A failed or interrupted setup must leave the path free for a retry.
trap '[[ $complete == true ]] || rm -rf -- "$created"' EXIT
printf '%s\n' '{"type":"module","private":true}' > package.json
pack() {
  local repo=$1 sha=$2 folder=${3:-.}
  git init -q "$repo"
  git -C "$repo" remote add origin "https://github.com/smithersai/$repo.git"
  git -C "$repo" fetch -q --depth=1 origin "$sha"
  git -C "$repo" checkout -q --detach FETCH_HEAD
  test "$(git -C "$repo" rev-parse HEAD)" = "$sha"
  npm pack --silent --ignore-scripts "./$repo/$folder"
}
pack vibelang 805dc4f74acd2c1b5457ab63716ac1e16490a93b packages/compiler
if [[ $stock == true ]]; then
  npm install --ignore-scripts --save-exact --no-audit --no-fund ./*.tgz
  complete=true
  exit 0
fi
pack vibelang-effect c35fadb750d942590bc5a9b9be6189908b557b1d
pack vibelang-smithers 256cf8d09f6c1799ff304f233fd3f05cec9a79fd
npm install --ignore-scripts --save-exact --no-audit --no-fund ./*.tgz \
  effect@4.1.1 @smthrs/flow@1.0.0-rc.23 @smthrs/plan@1.0.0-rc.23
complete=true
