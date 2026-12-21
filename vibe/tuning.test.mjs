import { readFileSync } from "node:fs"
import { test } from "node:test"
import { strict as assert } from "node:assert"
import { score, next } from "./tuning.mjs"

const baseline = { compileMs: 100, bytes: 100 }
const pair = (a,b) => [{ encode: 10, decode: 10 }, { encode: a, decode: b }]
const good = [pair(20,11), pair(15,14), pair(12,12)]
test("promotion bounds latency proxies, compile work, size and individual route regressions", () => {
  const result = score(good, baseline, baseline)
  assert.equal(result.accepted, true)
  assert.deepEqual(result.ratios, { encode: 1.5, decode: 1.2 })
  for (const change of [{ compileMs: 151 }, { bytes: 111 }])
    assert.equal(score(good, baseline, { ...baseline, ...change }).accepted, false)
  for (const bad of [
    Array(3).fill(pair(100, 9)),
    Array(3).fill(pair(10, 10)),
    [pair(10,10), pair(10,10), pair(100,100)],
    [pair(40,2), pair(14,14), pair(2,40)],
  ]) assert.equal(score(bad, baseline, baseline).accepted, false)
  for (const bad of [[], good.slice(1), [...good, pair(0, 10)], [...good, pair(NaN, 10)],
    [...good, [{ decode: 1 }, { encode: 2 }]]])
    assert.throws(() => score(bad, baseline, baseline))
})

test("a mixed server profile suggests narrower guarded passes and eventually exhausts search", () => {
  const history = [{ chain: next("http", []), result: { ratios: {encode: 1.25, decode: 0.8} } }]
  assert.deepEqual(next("http", history), [{ kind: "http", features: ["encode"] }])
  for (let i = 0; i < 6; ++i) history.push({chain: next("http", history)})
  assert.equal(next("http", history), undefined)
  assert.equal(next("effects", [{chain: next("effects", [])}]), undefined)
})

test("published tuning decisions replay from raw rates and backend samples", () => {
  for (const family of ["effects", "http"]) {
    const {baseline, history} = JSON.parse(readFileSync(
      new URL("./measurements/tune-" + family + ".json", import.meta.url)))
    for (const artifact of [baseline, ...history.map(h => h.candidate)]) {
      assert.equal(artifact.backendSamplesMs.length, 3)
      const median = values => [...values].sort((a,b) => a-b)[1]
      assert.equal(artifact.compileMs, median(artifact.backendSamplesMs) +
        (artifact.nativeSamplesMs ? median(artifact.nativeSamplesMs) : 0))
    }
    const past = []
    for (const row of history) {
      assert.deepEqual(row.chain, next(family, past))
      const computed = score(row.samples, baseline, row.candidate)
      assert.equal(computed.accepted, row.result.accepted)
      assert.ok(Math.abs(computed.utility - row.result.utility) < 1e-10)
      past.push(row)
    }
  }
})
