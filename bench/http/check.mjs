// Use the real pinned emitted application, including plugin projection.
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { project } from "../../vibe/project.mjs"
import { lowerHttp } from "../../vibe/http.mjs"

const dir = resolve(process.argv[2] ?? "build/http/ts")
const config = resolve(dir, "tsconfig.json")
const ts = createRequire(createRequire(config).resolve("vibelang/package.json"))("typescript")
const { modules } = await project(resolve(dir, "app.ts"), config)
const source = modules[0].js
function transform(js, ...features) { return lowerHttp(ts, js, features, "// native") }
assert.deepEqual(transform(source, "routes", "encode", "decode").counts, { routes: 3, encode: 1, decode: 1 })
assert.match(transform(source.replace("/serialization", "/books").replace("length: 100", "length: 30"),
  "encode").js, /repeat\(29\)/)
assert.match(transform(source.replaceAll("1000000", "850"), "decode").js, /100, 850\)/)
for (const [feature, before, after] of [
  ["encode", "seed.length !== 8", "seed.length < 8"],
  ["encode", "a-z", "a-z0-9"],
  ["decode", "checksum += item.id", "checksum += item.id + 1"],
  ["decode", "item.id < 0", "item.id <= 0"],
  ["decode", "return c.json({ count:", "console.log(body); return c.json({ count:"],
  ["routes", "app.onError", "app.use"],
  ["routes", "app.onError", "app.get('/user/12345678', c => c.body(null, 201)); app.onError"],
  ["routes", "fetch: app.fetch", "fetch: custom"],
]) {
  assert.ok(source.includes(before), before)
  assert.throws(() => transform(source.replace(before, after), feature))
}
console.log("HTTP grammar, schema variation and rejection checks passed")
