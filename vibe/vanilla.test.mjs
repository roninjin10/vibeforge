import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { frontendFor, findProject } from "./frontend.mjs"
import { project } from "./project.mjs"

const defaults = {
  strict: true, target: "ES2022", module: "ESNext", moduleResolution: "Bundler",
  types: [], lib: ["ES2022"], noEmit: true, skipLibCheck: true,
}

function fixture(t, options = {}, entry = "src/main.ts") {
  const root = mkdtempSync(join(tmpdir(), "vanilla ts "))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = name => join(root, name)
  function put(name, value) {
    mkdirSync(dirname(path(name)), { recursive: true })
    writeFileSync(path(name), typeof value === "string" ? value : JSON.stringify(value))
  }
  put("package.json", { type: "module" })
  put("tsconfig.json", {compilerOptions: {...defaults, ...options}, include: ["src"]})
  put(entry, "export const answer: number = 42")
  const compile = (incremental, kernel) => project(path(entry), path("tsconfig.json"), kernel, incremental)
  const incremental = async (id = "stock") => {
    const frontend = {reused: false}
    const info = await compile({state: path("cache"), id, frontend})
    return {info, hit: frontend.reused}
  }
  return { path, put, compile, incremental, entry: path(entry) }
}

test("find the nearest config from a nested entry and honor explicit files and directories", t => {
  const {path, put, entry} = fixture(t, {}, "src/feature/main.ts")
  assert.equal(findProject(entry), path("tsconfig.json"))
  put("src/tsconfig.json", {})
  assert.equal(findProject(entry), path("src/tsconfig.json"))
  assert.equal(findProject(entry, path(".")), path("tsconfig.json"))
  put("other.json", {})
  assert.equal(findProject(entry, path("other.json")), path("other.json"))
})

test("missing input, config and explicit directory errors name the failing path", t => {
  const {path, entry} = fixture(t)
  assert.throws(() => findProject(path("absent.ts")), /entry file not found.*absent.ts/)
  assert.throws(() => findProject(entry, path("wrong.json")), /project file not found.*wrong.json/)
  assert.throws(() => findProject(entry, path("src")), /project file not found.*tsconfig.json/)
  rmSync(path("tsconfig.json"))
  assert.throws(() => findProject(entry), /no tsconfig.json/)
})

test("plain TS is checked in memory without a VibeLang, TypeScript or plugin install in the app", async t => {
  const {compile, path} = fixture(t)
  const p = await compile()
  assert.equal(p.vibelang, null)
  assert.deepEqual(p.plugins, [])
  assert.equal(p.entry, "src/main.js")
  assert.match(p.modules[0].js, /const answer = 42/)
  assert.equal(p.compilerOptions.noEmit, true)
  for (const name of ["node_modules", ".irforge-virtual", "src/main.js"]) assert.ok(!existsSync(path(name)))
})

test("VibeLang syntax and plugin configuration never silently switch to plain TS", async t => {
  const {path, put, compile} = fixture(t)
  await assert.rejects(frontendFor(path("main.vibe"), path("tsconfig.json")), /modular vibelang/)
  put("vibe.config.json", {plugins:["example"]})
  await assert.rejects(compile(), /modular vibelang/)
})

test("an incompatible VibeLang installation fails with a targeted diagnostic", async t => {
  const {put, compile} = fixture(t)
  put("node_modules/vibelang/package.json", { name:"vibelang", version:"0.0.0" })
  await assert.rejects(compile(), /incompatible vibelang/)
})

test("noEmit, explicit .ts imports and rootDir keep the staged import graph executable", async t => {
  const {put, compile} = fixture(t, {rootDir:"src", allowImportingTsExtensions:true})
  put("src/main.ts", 'import {n} from "./value.ts"; export const answer = n')
  put("src/value.ts", "export const n = 42")
  const p = await compile()
  assert.equal(p.entry, "main.js")
  assert.match(p.modules.find(m=>m.path===p.entry).js, /from ".\/value.js"/)
})

for (const [ext, output] of [["mts","mjs"],["cts","cjs"]]) {
  test("NodeNext preserves ." + ext + " module format", async t => {
    const {compile} = fixture(t, {module:"NodeNext",moduleResolution:"NodeNext"}, "src/main."+ext)
    const p = await compile()
    assert.equal(p.entry, "src/main."+output)
    assert.match(p.modules[0].js, ext === "cts" ? /exports.answer/ : /export const answer/)
  })
}

test("JSON imports keep a staged copy of the checked data", async t => {
  const {put, compile} = fixture(t, {resolveJsonModule:true})
  put("src/main.ts", 'import data from "./data.json"; export const answer = data.answer')
  put("src/data.json", {answer:42})
  const p = await compile()
  assert.deepEqual(JSON.parse(p.modules.find(m=>m.path==="src/data.json").js), {answer:42})
})

for (const cjs of [false, true]) {
  test("paths aliases resolve local imports, re-exports and dynamic imports in " + (cjs ? "CommonJS" : "ESM"), async t => {
    const {put, compile} = fixture(t, {module:cjs ? "NodeNext":"ESNext",
      moduleResolution:cjs ? "NodeNext":"Bundler", paths:{"@/*":["./src/*"]}})
    if (cjs) put("package.json", {type:"commonjs"})
    put("src/lib/value.ts", "export const n = 42")
    put("src/main.ts", `import {n} from "@/lib/value.js"
      export {n as result} from "@/lib/value.js"
      export const load = () => import("@/lib/value.js")
      export const literal = "@/lib/value.js"
      export const answer = n`)
    const p = await compile()
    const js = p.modules.find(m=>m.path===p.entry).js
    assert.equal(js.split("./lib/value.js").length-1, 3, js)
    assert.equal(js.split("@/lib/value.js").length-1, 1, js)
  })
}

test("a third-party package stays external even with paths aliases", async t => {
  const {put, compile} = fixture(t, {paths:{"@/*":["./src/*"]}})
  put("node_modules/tiny/package.json", {name:"tiny", types:"index.d.ts"})
  put("node_modules/tiny/index.d.ts", "export declare const n: number")
  put("src/main.ts", 'import {n} from "tiny"; export const answer = n')
  assert.match((await compile()).modules[0].js, /from "tiny"/)
})

test("declaration files and unused roots are checked", async t => {
  const {put, compile} = fixture(t)
  put("src/extra.ts", 'const unrelated: string = 5')
  await assert.rejects(compile(), /extra.ts.*TS2322/)
  put("src/extra.ts", 'const unrelated: string = "ok"')
  put("src/global.d.ts", "declare const seed: string")
  put("src/main.ts", "export const answer: number = seed")
  await assert.rejects(compile(), /TS2322/)
  put("src/global.d.ts", "declare const seed: number")
  assert.deepEqual((await compile()).declarations, ["src/global.d.ts"])
})

test("an excluded entry cannot publish a different file", async t => {
  const {put, compile} = fixture(t)
  put("src/other.ts", "export const x = 1")
  put("tsconfig.json", {compilerOptions: defaults, files:["src/other.ts"]})
  await assert.rejects(compile(), /entry not included/)
})

test("extending a base config invalidates warm results when inherited rules change", async t => {
  const {put, incremental} = fixture(t)
  put("base.json", {compilerOptions: {...defaults,strict:false}})
  put("tsconfig.json", {extends:"./base.json",include:["src"]})
  put("src/main.ts", "export function echo(x) { return x }")
  assert.equal((await incremental()).hit, false)
  assert.equal((await incremental()).hit, true)
  put("base.json", {compilerOptions: defaults})
  await assert.rejects(incremental(), /TS7006/)
})

test("removals, package type and toolchain edits invalidate incremental results", async t => {
  const {put, path, incremental} = fixture(t, {module:"NodeNext",moduleResolution:"NodeNext"})
  put("src/main.ts", 'export {x} from "./dep.js"')
  put("src/dep.ts", "export const x = 8")
  assert.equal((await incremental()).hit, false)
  assert.equal((await incremental()).hit, true)
  assert.equal((await incremental("two")).hit, false)
  put("package.json", {type:"commonjs"})
  const changed = await incremental()
  assert.equal(changed.hit, false)
  assert.match(changed.info.modules.find(m=>m.path===changed.info.entry).js, /require/)
  rmSync(path("src/dep.ts"))
  await assert.rejects(incremental(), /TS2307/)
  put("src/dep.ts", "export const x = 9")
  assert.equal((await incremental()).hit, false)
  put("src/new.ts", "const wrong: number = false")
  await assert.rejects(incremental(), /TS2322/)
})

test("native eligibility still rejects top-level effects in vanilla projects", async t => {
  const {put, compile} = fixture(t)
  put("src/main.ts", "export function main(x:number){ return (x+7)|0 }")
  assert.deepEqual((await compile(undefined, "main")).expr, ["or",["add","x",7],0])
  put("src/main.ts", "Math.random(); export function main(x:number){ return (x+7)|0 }")
  await assert.rejects(compile(undefined,"main"), /unsupported native/)
})
