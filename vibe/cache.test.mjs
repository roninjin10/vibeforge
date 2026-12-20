import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { workflow, record } from "./cache.mjs"

test("replay survives corruption via Smithers and invalidates on version or input changes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "irforge-cache-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let calls = 0
  async function run(version, input, replayed, expected) {
    await workflow(dir, version, async (get, stats) => {
      const result = await get("example", input, () => ++calls)
      assert.equal(result, expected)
      assert.equal(stats.replayed, replayed)
    })
  }
  await run("one", 1, 0, 1)
  await run("one", 1, 1, 1)
  writeFileSync(join(dir, "steps-one.json"), "incomplete")
  assert.equal(record(dir, "steps-one").read(), undefined)
  await run("one", 1, 0, 1)
  await run("one", 2, 0, 2)
  await run("two", 2, 0, 3)
})
