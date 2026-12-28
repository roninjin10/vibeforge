import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { evaluate, emitAssembly, propose, prove, validate } from "./native.mjs"
import { emitBlocks } from "./vector.mjs"

const endian = ["or", ["or", ["shl", "x", 24], ["ushr", "x", 24]],
  ["or", ["shl", ["and", "x", 65280], 8], ["and", ["ushr", "x", 8], 65280]]]
const channels = ["or", ["and", "x", -16711936],
  ["or", ["shl", ["and", "x", 255], 16], ["and", ["ushr", "x", 16], 255]]]

test("instruction search produces provable candidates and samples cannot authorize a rewrite", async () => {
  for (const [source, expected] of [
    [endian, ["bswap", "x"]],
    [channels, ["rol", ["bswap", "x"], 24]],
    [["or", ["shl", "x", 11], ["ushr", "x", 21]], ["rol", "x", 11]],
    [["add", ["add", ["shl", "x", 2], "x"], 12], ["add", ["mul", "x", 5], 12]],
  ]) {
    assert.deepEqual(propose(source, { packed: true }), expected)
    const proof = await prove(source, expected)
    assert.equal(proof.ok, true, proof.reason)
  }
  const simple = ["or", ["shl", "x", 11], ["ushr", "x", 21]]
  assert.deepEqual(propose(simple), simple)
  const rare = ["ushr", ["and", "x", ["shl", "x", 1]], 31]
  // Build a predicate which fires only for input 613 (outside the probes).
  const delta = ["xor", "x", 613]
  const needle = ["xor", 1, ["ushr", ["or", delta, ["sub", 0, delta]], 31]]
  assert.equal(propose(needle), 0)
  assert.equal((await prove(needle, propose(needle))).counterexample, 613)
  assert.equal((await prove(rare, 0)).ok, false)
  assert.throws(() => validate(["bswap", "x", 1]))
  assert.throws(() => validate(["bswap"]))
  assert.throws(() => emitBlocks(["rol", "x", "x"]), /constant/)
  assert.throws(() => emitBlocks("x", { unroll: 0 }), /unroll/)
})

test("packed x86 agrees with the oracle for block tails, signed shifts and stream boundaries", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vibe-map-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const flags = process.platform === "darwin" ? ["-arch", "x86_64"] : ["-m64"]
  const build = (source) => {
    writeFileSync(join(dir, "map.S"), source)
    execFileSync("clang", [...flags, "-Os", "-DVIBE_MAP", join(import.meta.dirname, "driver.c"),
      "map.S", "-o", "map"], { cwd: dir })
  }
  const data = Int32Array.from({ length: 4103 }, (_, i) => Math.imul(i, 0x9e3779b9))
  const exe = join(dir, "map")
  const shuffle = process.platform === "darwin" && process.arch === "arm64" ||
    (process.platform === "linux" && spawnSync("grep", ["-qw", "ssse3", "/proc/cpuinfo"]).status === 0)
  const cases = [
    ["bswap", "x"], ["rol", ["bswap", "x"], 24], ["rol", "x", 11],
    ["add", ["mul", "x", 5], 12],
    ["mul", ["sub", "x", 27], ["xor", "x", 1234]],
    ["mul", "x", -213456789], ["rol", "x", 8],
    ["xor", ["shr", "x", 3], ["sub", ["and", "x", 13], ["ushr", "x", 7]]],
  ]
  for (const ssse3 of shuffle ? [false, true] : [false]) {
    for (const expr of cases) {
      build(emitAssembly(expr) + emitBlocks(expr, { ssse3 }))
      const expected = Buffer.from(data.map(x => evaluate(expr, x)).buffer)
      for (const n of [0, 1, 7, 15, 16, 17, data.length]) {
        const input = Buffer.from(data.buffer, 0, n * 4)
        assert.deepEqual(execFileSync(exe, ["--binary"], { input }), expected.subarray(0, n * 4))
      }
      assert.equal(spawnSync(exe, ["--binary"], { input: Buffer.alloc(3) }).status, 2)
    }
  }
})
