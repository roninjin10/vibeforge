import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { workflow } from "./cache.mjs"

// Equal-looking inputs must stay distinct, including across kinds and versions.
const inputs = [1, "1", [1], { a: 1 }, null]
const versions = ["one", "two"]
const damages = [
  (path) => writeFileSync(path, readFileSync(path, "utf8").replace(/serial\\":/, 'serial\\":9')),
  (path, other) => writeFileSync(path, readFileSync(other)),
  (path) => writeFileSync(path, readFileSync(path, "utf8").slice(0, -1)),
  (path) => rmSync(path),
]

function random(seed) {
  let x = seed
  return (n) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    return Math.floor((x / 2 ** 32) * n)
  }
}

for (const seed of [1, 29, 733]) {
  test(`generated cache history agrees with a map of receipts, seed ${seed}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "irforge-history-"))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const pick = random(seed)
    const durable = new Map()
    const last = { one: new Set(), two: new Set() }
    const damaged = new Set()
    const indexPath = (version) => join(dir, `steps-${version}.json`)
    let serial = 0

    for (let round = 0; round < 14; round++) {
      // The first two rounds give each version a valid index.
      const version = versions[round < 2 ? round : pick(2)]
      if (round && round % 3 === 0) {
        damages[round / 3 - 1](indexPath(version), indexPath(versions.find((v) => v !== version)))
        damaged.add(version)
        last[version] = new Set()
      }
      const steps = [["compile", inputs[0], "keep"]]
      for (let i = 0; i < 5; i++) {
        const kind = ["compile", "proof"][pick(2)]
        const outcome = kind === "proof" ? ["keep", "decline", "throw"][pick(3)] : "keep"
        steps.push([kind, inputs[pick(inputs.length)], outcome])
      }
      const fail = round > 1 && pick(4) === 0
      const current = new Set()

      const running = workflow(dir, version, async (get, stats) => {
        for (const [kind, input, planned] of steps) {
          const id = JSON.stringify([version, kind, input])
          const known = durable.get(id)
          const outcome = known ? "keep" : planned
          const where = JSON.stringify({ seed, round, version, kind, input, outcome, fail })
          const before = { replayed: stats.replayed, executed: stats.executed.length }
          let ran = 0
          let value
          const compute = () => {
            ran++
            if (outcome === "throw") throw new Error("compute failed")
            // Checked steps are deterministic, others expose any recomputation.
            value = { id, ok: outcome === "keep", serial: kind === "proof" ? 1 : ++serial }
            return value
          }
          const retain = kind === "proof" ? (r) => r.ok : undefined

          if (outcome === "throw") {
            await assert.rejects(get(kind, input, compute, retain), { message: "compute failed" }, where)
            assert.equal(ran, 1, where)
            continue
          }
          const result = await get(kind, input, compute, retain)
          assert.deepEqual(result, known ?? value, where)
          const replayed = stats.replayed - before.replayed
          if (current.has(id) || last[version].has(id)) {
            assert.deepEqual([replayed, ran], [1, 0], where)
          } else if (damaged.has(version)) {
            assert.equal(replayed, 0, where)
          }
          // A checked step may be recomputed to decide retention after an index miss.
          if (!known || kind === "compile") {
            assert.equal(ran, known ? 0 : 1, where)
            assert.equal(stats.executed.length - before.executed, ran, where)
          }
          if (outcome === "keep") {
            if (!known) durable.set(id, structuredClone(value))
            current.add(id)
          }
          // Callers own their result. Changing it must not alter a receipt.
          result.serial = -1
        }
        if (fail) throw new Error("stop")
      })

      if (fail) {
        await assert.rejects(running, { message: "stop" })
      } else {
        await running
        last[version] = current
        damaged.delete(version)
      }
    }
  })
}
