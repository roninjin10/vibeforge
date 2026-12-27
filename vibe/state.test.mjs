import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { execFileSync, spawnSync } from "node:child_process"
import { fileHash } from "./cache.mjs"

// Direct kernel builds need Clang and file, but neither Bun nor a real solver.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "vibe-state-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = name => join(root, name)
  const put = (name, body, options) => writeFileSync(path(name), body, options)
  mkdirSync(path("src"))
  put("package.json", '{"type":"module"}')
  put("tsconfig.json", JSON.stringify({
    compilerOptions: { module: "ESNext", target: "ES2022", types: [], strict: true },
    include: ["src"],
  }))
  put("src/app.ts", "export function plus(x: number) { return (x + 1) | 0 }")
  put("answer", "unsat\n")
  put("z3", `#!/bin/sh
if [ "$1" = --version ]; then echo "Z3 test"; exit 0; fi
cat >/dev/null
echo call >> "\${0%/*}/calls"
cat "\${0%/*}/answer"
`, { mode: 0o755 })
  const build = (args = [], nodeArgs = []) => spawnSync(process.execPath, [
    ...nodeArgs, join(import.meta.dirname, "build.mjs"), path("src/app.ts"),
    "--kernel", "plus", "--direct", "--state", path("state"), "--out", path("app"), ...args,
  ], { cwd: root, encoding: "utf8", timeout: 120000, env: { ...process.env, VIBE_Z3: path("z3") } })
  return { path, put, build }
}

test("an inconclusive proof is retried on the next build with the same state", t => {
  const { path, put, build } = setup(t)
  put("passes.json", '[{"kind":"expr","value":["sub","x",-1]}]')
  put("answer", "unknown\n")
  const args = ["--passes", path("passes.json")]
  const first = build(args)
  assert.notEqual(first.status, 0)
  assert.match(first.stderr, /unproved transformation: z3 returned "unknown"/)
  const calls = () => readFileSync(path("calls"), "utf8").trim().split("\n").length
  const before = calls()
  put("answer", "unsat\n")
  const second = build(args)
  assert.equal(second.status, 0, second.stderr)
  assert.ok(calls() > before)
  assert.equal(execFileSync(path("app"), ["35"], { encoding: "utf8" }), "36\n")
})

test("artifacts can be stored on a different filesystem from the project", t => {
  const { path, put, build } = setup(t)
  // Simulate a mount boundary around the state directory.
  put("exdev.mjs", `import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
const rename = fs.renameSync
const inside = p => String(p).startsWith(${JSON.stringify(path("state") + "/")})
fs.renameSync = (from, to) => {
  if (inside(from) !== inside(to)) throw Object.assign(Error("EXDEV: cross-device link"), { code: "EXDEV" })
  return rename(from, to)
}
syncBuiltinESMExports()
`)
  const result = build([], ["--import", pathToFileURL(path("exdev.mjs")).href])
  assert.equal(result.status, 0, result.stderr)
  const { id } = JSON.parse(result.stdout).winner
  assert.deepEqual(readdirSync(path("state/objects")), [id])
  assert.equal(fileHash(path("state/objects/" + id)), id)
  assert.equal(execFileSync(path("app"), ["35"], { encoding: "utf8" }), "36\n")
})
