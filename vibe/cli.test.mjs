import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"

const compiler = join(import.meta.dirname, "build.mjs")

// No build tool should be needed for validation or input errors.
function invoke(cwd, args, expectedError) {
  const result = spawnSync(process.execPath, [compiler, ...args], {
    cwd, encoding: "utf8", timeout: 30000,
    env: {...process.env, X64_BUN:join(cwd,"absent-bun"), VIBE_Z3:join(cwd,"absent-z3")},
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  if (expectedError) {
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, expectedError)
    assert.equal(result.stdout, "")
  } else {
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "vf test "))
  t.after(() => rmSync(root, {recursive:true, force:true}))
  mkdirSync(join(root,"src"))
  const put = (file, body) => writeFileSync(join(root,file),body)
  put("src/app.ts", "export const x: number = 42")
  put("src/data.d.ts", "declare const y: number")
  put("package.json", '{"type":"module"}')
  put("base.json", '{"compilerOptions":{"types":[],"lib":["ES2022"],"strict":true,"skipLibCheck":true}}')
  put("tsconfig.json", '{"extends":"./base.json","include":["src"]}')
  const run = (args, err) => invoke(root, ["src/app.ts", ...args], err)
  return {root, put, run}
}

test("help and validation flags do not need a project", () => {
  const cwd = process.cwd()
  assert.match(invoke(cwd, ["--help"]), /--check/)
  assert.match(invoke(cwd, ["-h"]), /--project/)
  invoke(cwd, [], /ENTRY/)
  invoke(cwd, ["x","--check","--out","file"], /--check accepts only/)
  invoke(cwd, ["x","--out","file","--direct"], /--direct requires --kernel/)
  invoke(cwd, ["x","--out","file","--map"], /--map requires --kernel/)
  invoke(cwd, ["x","--out","file","--ssse3"], /--ssse3 requires --map/)
  invoke(cwd, ["x","--out","file","--backend-samples","2"], /--backend-samples must/)
})

test("--check prints one JSON record, skips app execution and leaves no compiler state", t => {
  const {root, put, run} = setup(t)
  put("src/app.ts", "throw new Error('do not execute')")
  const before = readdirSync(root, {recursive:true}).sort()
  const result = JSON.parse(run(["--check"]))
  assert.equal(result.checked, true)
  assert.equal(result.entry, "src/app.ts")
  assert.equal(result.vibelang, null)
  assert.deepEqual(result.files, ["src/app.ts"])
  assert.deepEqual(readdirSync(root, {recursive:true}).sort(), before)
})

test("--check surfaces TypeScript diagnostics, including invalid config options", t => {
  const {put, run} = setup(t)
  put("src/app.ts", 'const x: string = 42')
  run(["--check"], /src\/app.ts.*TS2322/)
  put("tsconfig.json", '{"compilerOptions":{"unknownOption":true}}')
  run(["--check"], /unknownOption/)
})

test("--check --kernel checks the requested export without a solver", t => {
  const {put, run} = setup(t)
  put("src/app.ts", "export function plus(x:number) { return (x + 1) | 0 }")
  assert.ok(JSON.parse(run(["--check","--kernel","plus"])).checked)
  run(["--check","--kernel","not-a-name"], /invalid export/)
  put("src/app.ts", "export function plus(x:number) { return x / 2 }")
  run(["--check","--kernel","plus"], /unsupported native/)
})

test("binary and report cannot replace project inputs or build controls", t => {
  const {root, put, run} = setup(t)
  put("cases.json", "[[]]")
  put("passes.json", "[]")
  put("suite", "#!/bin/sh")
  const snapshot = file => readFileSync(join(root,file),"utf8")
  for (const [file, target, extra] of [
    ["src/app.ts","src/app.ts"], ["src/data.d.ts","src/data.d.ts"],
    ["package.json","package"], ["tsconfig.json","tsconfig"], ["base.json","base"],
    ["cases.json","cases",["--cases","cases.json"]], ["passes.json","passes",["--passes","passes.json"]],
    ["suite","suite",["--test","suite"]],
  ]) {
    const before = snapshot(file)
    run(["--out",target,...(extra??[])], /refusing to overwrite/)
    assert.equal(snapshot(file), before)
  }
  mkdirSync(join(root,"out.json"))
  run(["--out","out"], /regular files/)
})

test("bad cases and unsafe optimization options fail before invoking Bun", t => {
  const {put, run} = setup(t)
  for (const sample of ["null","[1]",'[["ok", 3]]','{"argv":[]}']) {
    put("cases.json", sample)
    run(["--out","out","--cases","cases.json"], /argv arrays/)
  }
  put("cases.json", "[")
  run(["--out","out","--cases","cases.json"], /invalid JSON in cases.json/)
  run(["--out","out","--bench"], /--bench needs --cases/)
  run(["--out","out","--allow-tested"], /require a general program/)
})

test("building without Bun suggests the runtime override", t => {
  const {run} = setup(t)
  run(["--out","app"], /Bun not found.*X64_BUN/)
})

test("an ARM runtime or older Bun cannot produce a mislabeled x86 build", t => {
  const {root, run} = setup(t)
  for (const probe of ["arm64 1.5.0", "x64 1.4.5"]) {
    writeFileSync(join(root, "absent-bun"), "#!/bin/sh\necho " + probe + "\n", {mode:0o755})
    run(["--out","app"], /set X64_BUN to an x64 Bun 1.5/)
  }
})
