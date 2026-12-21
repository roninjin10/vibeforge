import assert from "node:assert/strict"
import test from "node:test"
import { Effect, Context } from "effect"
import ts from "typescript"
import { lowerEffects } from "./effects.mjs"
import { lowerHttp } from "./http.mjs"

// These are deliberately self-contained programs, not outputs supplied by
// an agent. Exercise the rules in the public suite without syntax plugins.
const imports = 'import { Context, Effect } from "effect";'
const closed = imports + `
class Bias extends Context.Service()("Bias") {}
function score(n) {
  return Effect.gen(function* () {
    const x = yield* Effect.succeed(n * 3)
    const b = yield* Effect.service(Bias)
    return (x + b) | 0
  })
}
let total = 0
for (let i = 0; i < 100; i++) {
  total = total + Effect.runSync(Effect.provideService(score(i), Bias, 7))
}
console.log(total)`

function execute(source) {
  const values = []
  const run = new Function("Context", "Effect", "console", source.replace(imports, ""))
  run(Context, Effect, { log: value => values.push(value) })
  return values
}

test("Effect specialization matches the actual runtime with a numeric service", () => {
  const result = lowerEffects(ts, closed)
  assert.doesNotMatch(result.js, /Effect|Context|yield/)
  assert.equal(result.uses, 1)
  assert.deepEqual(execute(result.js), execute(closed))
  assert.deepEqual(execute(result.js), [15550])
})

test("Effect specialization preserves int32 wraparound, negatives and repeated consumers", () => {
  const source = imports + `
    function score(n) {
      return Effect.gen(function* () {
        const x = yield* Effect.succeed(n + 1)
        return x | 0
      })
    }
    console.log(Effect.runSync(score(2147483647)))
    console.log(Effect.runSync(score(-123)))
  `
  const result = lowerEffects(ts, source)
  assert.equal(result.uses, 2)
  assert.deepEqual(execute(result.js), execute(source))
  assert.deepEqual(execute(result.js), [-2147483648, -122])
})

for (const [label, before, after] of [
  ["async evaluation", "runSync", "runPromise"],
  ["failures", "succeed", "fail"],
  ["escaping helper", "function score", "export function score"],
  ["extra effects", "return (x + b)", "console.log(n); return (x + b)"],
  ["unbound service", "Bias, 7", "OtherService, 7"],
  ["nondeterminism", "n * 3", "Math.random()"],
]) {
  test("Effect specialization rejects " + label, () => {
    assert.ok(closed.includes(before))
    assert.throws(() => lowerEffects(ts, closed.replace(before, after)), /unsupported/)
  })
}

const header = "import { Hono } from 'hono';"
const server = header + `
const app = new Hono()
app.get('/ok', (c) => c.body(null, 200))
app.get('/product/:id', (c) => {
  const id = c.req.param('id')
  if (id.length !== 4 || !/^[0-9]{4}$/.test(id)) return c.body(null, 400)
  return c.json({id})
})
Bun.serve({ port: 8000, fetch: app.fetch })
`

function dispatch() {
  const { js, counts } = lowerHttp(ts, server, ["routes"])
  assert.equal(counts.routes, 2)
  let handle
  class Stub {
    get() {}
    fetch(req, listener) { return {req, listener} }
  }
  new Function("Hono", "Bun", js.replace(header, ""))(Stub, { serve(config) { handle = config.fetch } })
  return handle
}

test("Hono dispatcher preserves exact status, JSON MIME type and leading zeros", async () => {
  const fetch = dispatch()
  const empty = fetch(new Request("https://example.com/ok"))
  assert.equal(empty.status, 200)
  assert.equal(await empty.text(), "")
  const result = fetch(new Request("https://example.com/product/0042?x=2"))
  assert.equal(result.headers.get("content-type"), "application/json")
  assert.equal(await result.text(), '{"id":"0042"}')
})

test("non-matches delegate the original request and listener unchanged", () => {
  const fetch = dispatch(), listener = {}
  for (const [method, path] of [["HEAD","/ok"],["POST","/ok"],["GET","/ok/"],
    ["GET","/product/%30123"],["GET","/product/123"],["GET","/product/1234/"]]) {
    const req = new Request("https://example.com" + path, {method})
    const result = fetch(req, listener)
    assert.equal(result.req, req)
    assert.equal(result.listener, listener)
  }
})

test("Hono specialization rejects middleware, conflicting routes and unsupported features", () => {
  for (const extra of ["app.use(auth);", "app.get('/product/0001', (c)=>c.body(null, 404));",
    "app.get('/ok', (c)=>c.body(null, 500));"]) {
    assert.throws(() => lowerHttp(ts, server.replace("Bun.serve", extra+"Bun.serve"), ["routes"]))
  }
  for (const features of [[], ["unknown"], ["routes","routes"], ["routes","decode"]])
    assert.throws(() => lowerHttp(ts, server, features), /unsupported/)
})
