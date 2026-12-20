#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export IRFORGE_CHAIN="$PWD/examples/basic.chain"
echo 'export fn zsum(x: u32) u32 { return x +% 0; }' > "$tmp/kernel.zig"
echo '#[no_mangle] pub extern "C" fn rsum(x: u32) -> u32 {x.wrapping_add(0)}' > "$tmp/kernel.rs"
echo 'unsigned csum(unsigned x){return x+0;}' > "$tmp/kernel.c"
bin/irforge-obj zig "$tmp/kernel.zig" "$tmp/z.o" 2>"$tmp/zig.log" || { cat "$tmp/zig.log"; exit 1; }
bin/irforge-obj rust "$tmp/kernel.rs" "$tmp/r.o" 2>"$tmp/rust.log" || { cat "$tmp/rust.log"; exit 1; }
bin/clang -O3 -c "$tmp/kernel.c" -o "$tmp/c.o" 2>"$tmp/clang.log" || { cat "$tmp/clang.log"; exit 1; }
for log in "$tmp"/*.log; do
    grep 'irforge proved=' "$log" || { cat "$log"; exit 1; }
done
cat > "$tmp/main.c" <<'C'
extern unsigned zsum(unsigned), rsum(unsigned), csum(unsigned);
int main(void) {
    for (unsigned x = 0; x < 100000; ++x)
        if (zsum(x) != x || rsum(x) != x || csum(x) != x) return 1;
    return 0;
}
C
cc "$tmp/main.c" "$tmp/z.o" "$tmp/r.o" "$tmp/c.o" -o "$tmp/linked"
"$tmp/linked"
