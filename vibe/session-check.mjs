// Integration test and paired CLI/server timings on the same fixture and state.
import { spawn, execFileSync } from "node:child_process"
import { createInterface } from "node:readline"
import { mkdtempSync, cpSync, writeFileSync, rmSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { once } from "node:events"
import assert from "node:assert/strict"

const dir = mkdtempSync(join(resolve(process.argv[2]), "session-"))
const entry = join(dir, "index.ts"), out = join(dir, "app")
const file = join(dir, "add.ts")
cpSync(join(import.meta.dirname, "fixtures/stock"), dir, { recursive: true })
cpSync(join(import.meta.dirname, "fixtures/tsconfig.json"), join(dir, "tsconfig.json"))
const args = [join(import.meta.dirname, "build.mjs"), entry, "--kernel", "main", "--direct",
  "--out", out, "--incremental", "fixture", "--proof-cache", join(dir, "proofs")]
const server = spawn(process.execPath, [...args, "--serve"], { stdio: ["pipe", "pipe", "inherit"] })
const closed = once(server, "exit")
const lines = createInterface({ input: server.stdout })[Symbol.asyncIterator]()
async function send(action) {
  server.stdin.write(JSON.stringify({ action }) + "\n")
  const line = await lines.next()
  assert.ok(!line.done, "session exited")
  return JSON.parse(line.value)
}
function run() { return Number(execFileSync(out, ["35"])) }
try {
  const first = await send("build")
  assert.ok(first.cache?.executed.includes("proof"), JSON.stringify(first))
  const samples = { cli: [], build: [], ensure: [] }
  const modes = Object.keys(samples)
  for (let i = 0; i < 6; i++) {
    for (const mode of modes) {
      const start = performance.now()
      const report = mode === "cli"
        ? JSON.parse(execFileSync(process.execPath, args.map(x => x === out ? out + "-cli" : x))) : await send(mode)
      samples[mode].push(Number((performance.now() - start).toFixed(2)))
      assert.equal(report.winner?.id, first.winner.id)
      assert.equal(!!report.ensured, mode === "ensure")
      assert.equal(run(), 42)
    }
    modes.push(modes.shift())
  }
  const original = readFileSync(entry, "utf8")
  writeFileSync(entry, original.replaceAll("123", "42"))
  const changed = await send("build")
  assert.deepEqual(changed.frontend?.functions, { reused: ["bump"], lowered: ["main"] }, JSON.stringify(changed))
  assert.ok(changed.frontend.reusedTrees > 0)
  writeFileSync(file, 'export function bump(x: number) { return (x + 8) | 0 }')
  assert.deepEqual((await send("ensure")).frontend.functions.lowered, ["bump","main"])
  assert.equal(run(), 43)
  writeFileSync(file, 'export function bump(x: number): number { return "wrong" }')
  assert.match((await send("build")).error, /not assignable/)
  assert.equal(run(), 43)
  cpSync(join(import.meta.dirname, "fixtures/stock/add.ts"), file)
  writeFileSync(entry, original)
  writeFileSync(out, "broken")
  const repaired = await send("ensure")
  assert.equal(repaired.proofHits, 1)
  assert.equal(run(), 42)
  const isolated = JSON.parse(execFileSync(process.execPath, [...args, "--state", join(dir, "second")]))
  assert.equal(isolated.proofHits, 1)
  assert.deepEqual(isolated.cache.executed, ["x86"])
  console.log(JSON.stringify(samples))
} finally {
  server.stdin.end()
  await closed
  rmSync(dir, { recursive: true, force: true })
}
