import { test } from "node:test"
import { spawnSync, execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"

test("native reduction agrees with JSON.parse on every accepted mutation and chunk split", () => {
  const root = mkdtempSync(join(tmpdir(), "reduce-"))
  try {
    const path = join(root, "check")
    writeFileSync(path + ".cc", `
#include "reduce.cc"
#include <iostream>
#include <string>
int main() {
  std::string s;
  while (std::getline(std::cin, s)) {
    const auto p = reinterpret_cast<const uint8_t *>(s.data());
    // Force the next valid record to train, then check every SIMD lane
    // against the scalar state machine with mutations of that same record.
    layout.cooldown = 0;
    layout.size = 0;
    auto r = ir_reduce(p, s.size(), 2, 100, nullptr, 1);
    if (r >= 0 && layout.size) {
      if (layout.apply(p, s.size(), 2, 100) != r) return 3;
      std::string changed = s;
      for (size_t i = 0; i < s.size(); ++i) {
        for (int byte = 0; byte <= 255; ++byte) {
          changed[i] = static_cast<char>(byte);
          auto q = reinterpret_cast<const uint8_t *>(changed.data());
          int fast = layout.apply(q, s.size(), 2, 100);
          if (fast >= 0) {
            uint8_t frame[160]{};
            if (fast != ir_reduce(q, s.size(), 2, 100, frame, 1)) return 4;
          }
        }
        changed[i] = s[i];
      }
    }
    for (unsigned step : {1u, 7u, 16u, 31u, 85u}) {
      uint8_t state[160]{};
      int32_t part = -2;
      for (size_t i = 0; i < s.size() && part == -2; i += step)
        part = ir_reduce(p+i, std::min<size_t>(s.size()-i, step), 2, 100, state, i+step >= s.size());
      if (part != r) return 2;
    }
    std::cout << r << '\\n';
  }
}`)
    execFileSync("clang++", ["-std=c++17", "-O2", "-Wall", "-Wextra", "-Werror", "-I", import.meta.dirname,
      ...(process.platform === "darwin" ? ["-arch", "x86_64"] : ["-m64"]),
      ...(process.env.SANITIZE ? ["-fsanitize=address,undefined", "-fno-sanitize-recover=all"] : []),
      path + ".cc", "-o", path])
    const base = '{"items":[{"id":0,"x":[true,false,{},[],null,{"id":"abcdefghijklmnopqrstuvwxyz"}]},{"id":100}]}'
    const corpus = [base, base.replace("100", "101"), base.replace("100", "-1"),
      base.replace("100", "1e2"), base.replace("100", "0.0"), base.replace("100", "00"),
      base.replace("100", '1,"id":2'), base.replace("id", String.raw`i\u0064`),
      base.replace("id", "é"), base.replace("true", "[".repeat(80) + "]".repeat(80)),
      base + "0", base.replace("100", "9007199254740993"), base.replace("true", '"\u0000"')]
    const symbols = '0a",{}[]:21\\ \t\u0001'
    for (let i = 0; i < base.length; i++) {
      corpus.push(base.slice(0, i) + base.slice(i + 1))
      for (const c of symbols) for (const n of [0, 1]) corpus.push(base.slice(0, i) + c + base.slice(i + n))
    }
    for (let i = 0; i <= 100; i++) corpus.push(JSON.stringify({ items: [{id: i}, {id: 100 - i}] }))
    const p = spawnSync(path, [], { input: corpus.join("\n") + "\n", encoding: "utf8" })
    assert.equal(p.status, 0, p.stderr)
    const results = p.stdout.trim().split("\n").map(Number)
    assert.equal(results.length, corpus.length)
    assert.equal(results[0], 100)
    assert.ok(results.slice(1,13).every(n => n === -1))
    assert.ok(results.slice(-101).every(n => n === 100))
    results.forEach((sum, i) => {
      if (sum === -1) return
      const {items} = JSON.parse(corpus[i])
      assert.ok(Array.isArray(items) && items.length === 2)
      assert.ok(items.every(x => Number.isInteger(x.id) && x.id >= 0 && x.id <= 100))
      assert.equal(sum, items[0].id + items[1].id)
    })
  } finally { rmSync(root, { recursive: true, force: true }) }
})
