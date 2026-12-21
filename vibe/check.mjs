// Usage: node vibe/check.mjs <directory with modular compiler and plugins installed>
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, cpSync, writeFileSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createRequire } from "node:module"
import { lowerEffects } from "./effects.mjs"
import assert from "node:assert/strict"
const base = resolve(process.argv[2])
const temp = mkdtempSync(join(base, "irforge-test-"))
const here = import.meta.dirname,
  fixtures = join(here, "fixtures")
const path = (relative) => join(temp, relative)
function compile(name, extra = [], fail = false) {
  const out = path(name + "-app")
  const args = [
    join(here, "build.mjs"),
    path(name + "/index." + (name === "stock" ? "ts" : "vibe")),
    "--out",
    out,
    ...extra,
  ]
  const r = spawnSync(process.execPath, args, { encoding: "utf8", timeout: 120000 })
  if (fail) {
    assert.notEqual(r.status, 0)
    return r.stderr
  }
  assert.equal(r.status, 0, r.stderr)
  assert.match(execFileSync("file", ["-b", out], { encoding: "utf8" }), /x86[-_]64/)
  return JSON.parse(r.stdout)
}
function run(name, args = []) {
  return execFileSync(path(name + "-app"), args, { encoding: "utf8" }).trim()
}
try {
  for (const name of ["stock", "effect", "smithers"]) {
    cpSync(join(fixtures, name), path(name), { recursive: true })
    cpSync(join(fixtures, "tsconfig.json"), path(name + "/tsconfig.json"))
  }
  const kernel = ["--kernel", "main", "--incremental", "pinned"],
    chain = [...kernel, "--passes", join(fixtures, "passes.json")]
  const first = compile("stock", chain)
  assert.equal(first.winner.backend, "x86")
  assert.deepEqual(first.winner.evidence, ["int32 equivalence", "int32 equivalence"])
  assert.equal(run("stock", ["35", "2147483647"]), "42\n-2147483642")
  const warm = compile("stock", chain)
  assert.deepEqual(warm.cache.executed, [])
  assert.equal(warm.cache.calls, warm.cache.replayed)
  assert.equal(warm.frontend.reused, true)
  assert.equal(compile("stock", ["--kernel", "main"]).frontend.reused, false)
  const extra = path("stock/extra.ts")
  writeFileSync(extra, 'const bad: string = 1')
  assert.match(compile("stock", chain, true), /not assignable/)
  writeFileSync(extra, 'type Good = string')
  assert.equal(compile("stock", chain).frontend.reused, false)
  const config = path("stock/tsconfig.json")
  const original = readFileSync(config, "utf8")
  writeFileSync(config, '{"compilerOptions":{"noSuchOption":true}}')
  assert.match(compile("stock", chain, true), /noSuchOption/)
  writeFileSync(config, original)
  writeFileSync(path("wrong.json"), '[{"kind":"expr","value":1}]')
  assert.match(compile("stock", [...kernel, "--passes", path("wrong.json")], true), /unproved/)
  assert.equal(run("stock", ["35"]), "42")
  const direct = compile("stock", [...kernel, "--direct", "--map"])
  assert.equal(direct.baseline, null)
  assert.deepEqual(direct.winner.optimization.value, ["add", "x", 7])
  const packed = execFileSync(path("stock-app"), ["--binary"], {
    input: Buffer.from(Int32Array.from([35, 1, 2147483647, -7, 0]).buffer),
  })
  assert.deepEqual(packed, Buffer.from(Int32Array.from([42, 8, -2147483642, 0, 7]).buffer))
  const dependency = path("stock/add.ts")
  writeFileSync(dependency, readFileSync(dependency, "utf8").replace("+ 7", "+ 8"))
  assert.ok(compile("stock", kernel).cache.executed.includes("x86"))
  assert.equal(run("stock", ["35"]), "43")
  writeFileSync(dependency, "export function bump(x: number) { return x / 2 }")
  assert.match(compile("stock", kernel, true), /unsupported native/)
  const cases = ["--cases", join(fixtures, "cases.json"), "--incremental", "pinned"]
  const effect = compile("effect", cases)
  assert.equal(effect.winner.backend, "aot")
  assert.equal(run("effect"), "42")
  assert.deepEqual(compile("effect", cases).cache.executed, [])
  const suite = path("suite")
  writeFileSync(suite, '#!/bin/sh\n[ "$("$1")" = "42" ] || exit 1\n', { mode: 0o755 })
  const edit = path("edits.json")
  const replace = (after) =>
    writeFileSync(edit, JSON.stringify([{ kind: "edit", path: "index.vibe.js", before: "first + 7", after }]))
  const options = [...cases, "--passes", edit, "--test", suite]
  replace("first + 99")
  assert.match(compile("effect", options, true), /disabled pass/)
  assert.match(compile("effect", [...options, "--allow-tested"], true), /observable output differs/)
  replace("7 + first")
  assert.ok(compile("effect", [...options, "--allow-tested"]).suite)
  assert.equal(run("effect"), "42")
  const effects = ["--passes", join(fixtures, "hot/passes.json")]
  assert.match(compile("effect", effects, true), /disabled pass/)
  assert.match(compile("effect", [...cases, ...effects]).winner.evidence[0], /closed synchronous/)
  assert.equal(run("effect"), "42")
  cpSync(join(fixtures, "hot"), path("hot"), { recursive: true })
  compile("hot", [...cases, ...effects])
  assert.equal(run("hot"), "-544692296")
  const ts = createRequire(join(base, "package.json"))("typescript")
  const closed = 'import {Effect} from "effect"; function score(n){return Effect.gen(function*(){' +
    'const x = yield* Effect.succeed(n); return x + 1; });} console.log(Effect.runSync(score(4)));'
  assert.doesNotMatch(lowerEffects(ts, closed).js, /Effect/)
  for (const changed of [
    closed + "score(1);", closed + "export {score};", closed.replace("succeed", "fail"),
    closed.replace("succeed(n)", "succeed(Math.random())"), closed.replace("runSync", "runPromise"),
    closed.replace("score(4)", "score({})"), closed.replace("score(n)", "score(Effect)"),
    closed.replace("const x", "console.log(0); const x"), closed.replace("n);", "unknown);"),
  ]) assert.throws(() => lowerEffects(ts, changed))
  const smithers = compile("smithers", cases)
  assert.equal(smithers.plugins.length, 2)
  assert.equal(run("smithers"), "[42,42]")
  assert.equal(compile("smithers", cases).frontend.reused, true)
  writeFileSync(path("smithers/vibe.config.json"), '{"plugins":[]}')
  assert.match(compile("smithers", cases, true), /error TS/)
  console.log(
    "Stock, Effect and Smithers passed. Verified x86 execution, proof rejection, differential tests, reuse and invalidation.",
  )
} finally {
  rmSync(temp, { recursive: true, force: true })
}
