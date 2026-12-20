#!/usr/bin/env bash
# Run on a trusted Guillotine checkout. Use a fresh build directory.
set -euo pipefail
root=$PWD
repo=$(cd "${1:?pass Guillotine repo}" && pwd)
export IRFORGE_CHAIN="$root/${2:-library/or-zero.chain}"
llvm=$(cat build/llvm-bin)
zig=${ZIG:-zig}
dir=$(mktemp -d "$root/build/full.XXXXXXXX")
echo "Results in $dir"
node bench/block.mjs > "$dir/block.json"
cd "$repo"
"$zig" build bench-blocks-build -Doptimize=ReleaseFast --verbose > "$dir/build.log" 2>&1
# Replay the compiler argv, never evaluate shell text from build logs.
python3 - "$dir" <<'PY'
import pathlib, shlex, subprocess, sys
d = pathlib.Path(sys.argv[1])
commands = [line.removeprefix('info(verbose): ') for line in (d/'build.log').read_text().splitlines()
            if line.startswith('info(verbose): ') and ' build-exe ' in line
            and ' --name guillotine-bench-blocks ' in line]
args = [s for s in shlex.split(commands[-1]) if s != '--listen=-']
subprocess.run(args + ['-fno-emit-bin','--verbose-llvm-bc='+str(d/'raw.bc')],check=True)
PY
for trial in 1 2 3; do
    order=(forge stock)
    if [[ $trial = 2 ]]; then order=(stock forge); fi
    for name in "${order[@]}"; do
        flags=()
        if [[ $name = forge ]]; then flags=("-fpass-plugin=$root/build/IRForge.so"); fi
        /usr/bin/time -p "$llvm/clang" -O3 -c -fPIE -ffunction-sections -Wno-override-module \
          ${flags[@]+"${flags[@]}"} "$dir/raw.bc" -o "$dir/$name.o" 2>"$dir/$name$trial.log"
        echo "$name $trial $(grep '^real ' "$dir/$name$trial.log")"
        if [[ $trial = 1 ]]; then
            "$zig" build bench-blocks-build -Doptimize=ReleaseFast \
              -Dbench-blocks-object="$dir/$name.o" --prefix "$dir/$name"
        fi
    done
done
node "$root/bench/replay.mjs" "$dir/block.json" "$dir/stock/bin/guillotine-bench-blocks" \
  "$dir/forge/bin/guillotine-bench-blocks" | tee "$dir/replay.json"
