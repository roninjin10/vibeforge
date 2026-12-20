// Compare the same CLI boundary, including IR parsing, proofs and printing.
// Capture and compare every result outside the timed region.
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"

const files = [process.argv[2], "build/irforge"]
const rules = readFileSync("library/identities.chain", "utf8").trim()
const dir = mkdtempSync(join(tmpdir(), "engine-"))
const large = join(dir, "large.ll")
const report = {}
try {
  const input = Array.from({ length: 3000 }, (_, i) => `define i32 @test${i}(i32 %x) {
entry:
  %test = icmp eq i32 %x, 0
  br i1 %test, label %yes, label %no
yes:
  ret i32 1
no:
  %result = add i32 %x, 17
  ret i32 %result
}`).join("\n")
  writeFileSync(large, input)
  const extra = Array.from({length: 48}, (_, i) => "i" + (i + 1) + " (sub x 0) = x").join("\n")
  for (const [name, file, chain] of [
    ["guillotine", "build/guillotine.bc", rules],
    ["single", large, "i32 (or x 0) = x"],
    ["library", large, rules],
    ["long", large, rules + "\n" + extra],
  ]) {
    const timings = report[name] = { prior: [], current: [] }
    let reference
    for (let i = 0; i <= 12; i++) {
      for (const k of [i % 2, 1 - i % 2]) {
        const start = performance.now()
        const r = spawnSync(files[k], [file, chain], {maxBuffer: 16 * 1024 * 1024})
        const ms = performance.now() - start
        assert.equal(r.status, 0, String(r.stderr))
        reference ??= r
        assert.ok(reference.stdout.equals(r.stdout) && reference.stderr.equals(r.stderr))
        if (i) timings[k ? "current" : "prior"].push(Number(ms.toFixed(3)))
      }
    }
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  rmSync(dir, {recursive:true, force:true})
}
