// Public end-to-end coverage. No setup-test.sh, plugins or registry access.
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync, execFileSync } from "node:child_process"
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileHash } from "../cache.mjs"

const compiler = resolve(import.meta.dirname, "../build.mjs")
const example = resolve(import.meta.dirname, "../../examples/vanilla")

function app(t) {
  const root = mkdtempSync(join(tmpdir(), "vanilla app "))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  cpSync(example, root, { recursive: true, filter: path => !path.endsWith("/.irforge") })
  const path = name => join(root,name)
  const out = path("dist/cart")
  const entry = path("src/main.ts")
  const put = (name, body) => writeFileSync(path(name), body)
  function build(extra = [], error) {
    const result = spawnSync(process.execPath,
      [compiler, entry, "--out", out, "--incremental", "vanilla-v1", ...extra],
      {encoding:"utf8", timeout:420000, cwd:tmpdir()})
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    assert.ok(!readdirSync(root).some(f => f.startsWith(".irforge-stage-")))
    if (error) {
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, error)
      return
    }
    assert.equal(result.status, 0, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(fileHash(out), report.winner.id)
    assert.equal(report.vibelang, null)
    assert.equal(report.winner.backend, "aot")
    assert.deepEqual(report.plugins, [])
    assert.match(execFileSync("file", ["-b", out], { encoding: "utf8" }), /x86[-_]64/)
    assert.equal(existsSync(path("node_modules")), false)
    return report
  }
  return { build, out, path, put, run: (...args) =>
    execFileSync(out, args, { encoding:"utf8", cwd:tmpdir(), timeout:60000 }).trim() }
}

test("vanilla app builds, replays and invalidates imported JSON outside the compiler tree", t => {
  const {build, out, path, put, run} = app(t)
  const args = ["--cases", path("cases.json")]
  const first = build(args)
  assert.equal(first.cases, 1)
  assert.equal(run(), "Total: $42.00")
  const repeat = build(args)
  assert.ok(repeat.frontend.reused)
  assert.deepEqual(repeat.cache.executed, [])
  assert.equal(first.winner.id, repeat.winner.id)
  put("src/items.json", '[{"cents": 450, "quantity": 2}]')
  const changed = build(args)
  assert.equal(changed.frontend.reused, false)
  assert.notEqual(changed.winner.id, first.winner.id)
  assert.equal(run(), "Total: $9.00")
  const before = fileHash(out + ".json")
  put("src/items.json", '[{"cents": "wrong", "quantity": 2}]')
  build(args, /TS2345/)
  assert.equal(fileHash(out + ".json"), before)
  assert.equal(run(), "Total: $9.00")
})

test("a real CLI handles aliases and spaced arguments, and suite failure preserves the last release", t => {
  const {build, out, path, put, run} = app(t)
  const config = JSON.parse(readFileSync(path("tsconfig.json")))
  config.compilerOptions.paths = { "@cart/*":["./src/*"] }
  put("tsconfig.json", JSON.stringify(config))
  put("src/main.ts", `
    import { total } from "@cart/total"
    import items from "./items.json"
    declare const process: { argv: string[] }
    console.log(process.argv[2] ?? "default", total(items))
  `)
  put("cases.json", '[[],["two words"]]')
  const suite = path("suite")
  writeFileSync(suite, '#!/bin/sh\n[ "$( "$1" sale )" = "sale 4200" ]\n', {mode:0o755})
  const args = ["--project", path("."), "--cases", path("cases.json"), "--test", suite]
  const result = build(args)
  assert.ok(result.suite)
  assert.equal(result.cases, 2)
  assert.equal(run("two words"), "two words 4200")
  const before = fileHash(out + ".json")
  put("suite", "#!/bin/sh\nexit 17\n")
  build(args, /suite failed 17/)
  assert.equal(fileHash(out + ".json"), before)
  assert.equal(fileHash(out), result.winner.id)
})
