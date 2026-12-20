import { execFileSync } from "node:child_process"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { mkdtempSync, rmSync, cpSync, writeFileSync } from "node:fs"
import assert from "node:assert/strict"
import { emitBlocks } from "./vector.mjs"
import { project } from "./project.mjs"
import { propose, prove, emitAssembly, cost } from "./native.mjs"

const [base, prior, factor = "4", isa = "sse2", size = "small"] = process.argv.slice(2)
assert.ok(["sse2","ssse3"].includes(isa) && ["large","small"].includes(size))
const old = await import(pathToFileURL(resolve(prior, "native.mjs")))
const temp = mkdtempSync(join(resolve(base), "bench-"))
const fixtures = join(import.meta.dirname, "fixtures")
const results = {}
try {
  cpSync(join(fixtures, "words/index.ts"), join(temp, "index.ts"))
  const config = join(temp, "tsconfig.json")
  cpSync(join(fixtures, "tsconfig.json"), config)
  for (const name of ["endian", "rotate", "address", "channels"]) {
    const { expr } = await project(join(temp, "index.ts"), config, name)
    const candidate = propose(expr, { packed: true })
    assert.equal((await prove(expr, candidate)).ok, true)
    let asm = ""
    for (const [symbol, body] of [["prior", old.emitAssembly(expr)], ["current", emitAssembly(candidate)]]) {
      asm += "#define VIBE_MAIN " + (process.platform === "darwin" ? "_" : "") + symbol +
        "\n" + body + "\n#undef VIBE_MAIN\n"
    }
    writeFileSync(join(temp, "kernel.S"), asm + emitBlocks(candidate, { unroll: Number(factor), ssse3: isa === "ssse3" }))
    const flags = process.platform === "darwin" ? ["-arch", "x86_64"] : ["-m64"]
    execFileSync("clang", [...flags, ...(size === "large" ? ["-DLARGE"] : []), "-O3", "-DKERNEL=" + name, "kernel.S",
      join(import.meta.dirname, "bench-native.c"), "-o", "bench"], { cwd: temp })
    const raw = execFileSync(join(temp, "bench"), { encoding: "utf8" })
    results[name] = { isa, size, unroll: Number(factor), priorCost: old.cost(expr), cost: cost(candidate), candidate, ...JSON.parse(raw) }
  }
  console.log(JSON.stringify(results, null, 2))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
