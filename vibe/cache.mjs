import { createHash } from "node:crypto"
import { readFileSync, mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export const digest = (x) => createHash("sha256").update(x).digest("hex")
export const fileHash = (path) => digest(readFileSync(path))

// These are accelerators for a trusted, private build directory. An incomplete
// or corrupt record is a miss. Include the lookup key in the integrity check.
export function record(state, key) {
  const path = join(state, key + ".json")
  return {
    read() {
      try {
        const data = readFileSync(path, "utf8")
        const body = data.slice(64)
        if (digest(key + body) === data.slice(0, 64)) return JSON.parse(body)
      } catch {
        // Recompute via the normal workflow.
      }
    },
    write(value) {
      const body = JSON.stringify(value)
      const temp = path + "." + process.pid
      mkdirSync(state, { recursive: true })
      writeFileSync(temp, digest(key + body) + body, { mode: 0o600 })
      renameSync(temp, path)
    },
  }
}

// Keep a compact index of the last build's Smithers receipts. We still run
// the build logic, including artifact hashing, cases and suites, on every hit.
export async function workflow(state, version, body, session) {
  const index = record(state, "steps-" + version)
  const previous = index.read() ?? {}
  const current = {}
  const stats = { calls: 0, executed: [], replayed: 0 }
  let store
  async function cached(kind, input, compute, retain) {
    const key = digest(JSON.stringify([version, kind, input]))
    stats.calls++
    let value = current[key] ?? previous[key]
    if (value === undefined) {
      if (retain) {
        // A durable receipt cannot be withdrawn, so decide before storing it.
        const result = await compute()
        if (!retain(result)) {
          stats.executed.push(kind)
          return result
        }
        compute = () => result
      }
      store ??= session?.stores.get(version) ?? (await import("./flow.mjs")).openStore(state, version)
      session?.stores.set(version, store)
      value = await store.get(kind, key, compute, stats)
    } else stats.replayed++
    current[key] = value
    return JSON.parse(value)
  }
  try {
    await body(cached, stats)
    if (store) index.write(current)
  } finally {
    if (!session) await store?.dispose()
  }
}
