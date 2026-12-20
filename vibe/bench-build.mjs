// Compare fresh processes, including module startup, testing and publication.
import { execFileSync } from "node:child_process"
import { join, resolve } from "node:path"
import { mkdtempSync, rmSync, cpSync } from "node:fs"
import assert from "node:assert/strict"

const [project, prior, count = "7"] = process.argv.slice(2)
const temp = mkdtempSync(join(resolve(project), "comparison-"))
const here = import.meta.dirname
try {
  const report = {}
  for (const name of ["stock", "effect", "smithers"]) {
    const dir = join(temp, name)
    cpSync(join(here, "fixtures", name), dir, { recursive: true })
    cpSync(join(here, "fixtures/tsconfig.json"), join(dir, "tsconfig.json"))
    const kernel = name === "stock"
    const entry = join(dir, kernel ? "index.ts" : "index.vibe")
    const args = kernel ? ["--kernel", "main"] : ["--cases", join(here, "fixtures/cases.json")]
    const variants = ["prior", "current", "incremental"]
    if (kernel) variants.push("direct")
    const results = report[name] = {}
    for (let i = 0; i <= Number(count); i++) {
      for (const key of variants) {
        // Share the new backend cache between the two frontend modes.
        const old = key === "prior"
        const out = join(temp, "app")
        const command = [
          join(old ? resolve(prior) : here, "build.mjs"), entry, "--out", out,
          "--state", join(temp, (old ? "old-" : key === "direct" ? "direct-" : "new-") + name), ...args,
          ...(key === "direct" ? ["--direct"] : []),
          ...(["incremental", "direct"].includes(key) ? ["--incremental", "fixture-v1"] : []),
        ]
        const start = performance.now()
        const data = execFileSync(process.execPath, command, { encoding: "utf8" })
        const ms = Math.round(performance.now() - start)
        const build = JSON.parse(data)
        if (i) {
          assert.deepEqual(build.cache.executed, [])
          if (!old) assert.equal(build.frontend.reused, ["incremental", "direct"].includes(key))
          results[key].push(ms)
        } else results[key] = []
        const value = execFileSync(out, kernel ? ["35"] : [], { encoding: "utf8" }).trim()
        assert.equal(value, name === "smithers" ? "[42,42]" : "42")
      }
      variants.push(variants.shift())
    }
    console.error(name, results)
  }
  console.log(JSON.stringify(report, null, 2))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
