import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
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

test("a result the caller declines to retain is computed again", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "irforge-retain-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const answers = [{ ok: false }, { ok: true }]
  const seen = []
  const run = () => workflow(dir, "one", async (get, stats) => {
    const result = await get("proof", 1, () => answers.shift(), (r) => r.ok)
    seen.push([result.ok, stats.executed.length, stats.replayed])
  })
  await run()
  await run()
  await run()
  assert.deepEqual(seen, [[false, 1, 0], [true, 1, 0], [true, 0, 1]])
})

test("a failed workflow leaves the previous index intact", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "irforge-failed-workflow-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let calls = 0
  await workflow(dir, "one", async (get) => {
    assert.equal(await get("example", 1, () => ++calls), 1)
  })
  const path = join(dir, "steps-one.json")
  const before = readFileSync(path, "utf8")
  await assert.rejects(workflow(dir, "one", async (get) => {
    assert.equal(await get("example", 1, () => ++calls), 1)
    assert.equal(await get("example", 2, () => ++calls), 2)
    throw new Error("stop")
  }), { message: "stop" })
  assert.equal(readFileSync(path, "utf8"), before)
  await workflow(dir, "one", async (get, stats) => {
    assert.equal(await get("example", 1, () => ++calls), 1)
    assert.equal(await get("example", 2, () => ++calls), 2)
    assert.equal(stats.replayed, 1)
  })
  assert.equal(calls, 2)
})
