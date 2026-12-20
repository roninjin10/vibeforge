import { Action, Flow, Interpreter } from "@smthrs/flows"
import { NodeRuntime } from "@smthrs/platform-node"
import { Cause, Effect, Exit, Layer, References, Schema } from "effect"
import { createHash } from "node:crypto"
import { readFileSync, mkdirSync } from "node:fs"
import { join } from "node:path"

export const digest = (x) => createHash("sha256").update(x).digest("hex")
export const fileHash = (path) => digest(readFileSync(path))
export function workflow(state, version, body) {
  mkdirSync(state, { recursive: true })
  const stats = { calls: 0, executed: [] }
  // The compiler owns the content-addressed artifact store. Smithers persists
  // small receipts instead of copying a full runtime into every history row.
  const pending = new Map()
  const payload = { kind: Schema.String, key: Schema.String }
  const step = Action.make("vibe/CompileStep", {
    payload,
    success: Schema.String,
    implementationVersion: version,
    fileBoundary: { readSet: [], writeSet: [], boundaryMode: "hard" },
    idempotencyKey: ({ kind, key }) => kind + "-" + key,
  })
  const run = Flow.make("vibe/Compile", {
    payload,
    success: Schema.String,
    body: (input) => step.call(input),
  })
  const flows = Interpreter.layer(run).pipe(
    Layer.provideMerge(
      step.toLayer(
        ({ kind, key }) =>
          Effect.promise(async () => {
            stats.executed.push(kind)
            return JSON.stringify(await pending.get(key)())
          }),
        { implementationVersion: version },
      ),
    ),
    Layer.provideMerge(Action.layerImplementations),
    Layer.provideMerge(Action.layerCacheEnvironment({ layers: [version], capabilities: {} })),
  )
  const host = NodeRuntime.layerHost(
    { filename: join(state, "vibe.db"), workspaceRoot: state, owner: { hostId: "vibe-" + process.pid } },
    flows,
  )
  function* cached(kind, input, compute) {
    const key = digest(JSON.stringify([kind, input]))
    stats.calls++
    pending.set(key, compute)
    try {
      const result = yield* Effect.exit(run.execute({ kind, key }))
      if (Exit.isFailure(result)) throw Error(Cause.pretty(result.cause))
      return JSON.parse(result.value)
    } finally {
      pending.delete(key)
    }
  }
  return Effect.runPromise(
    Effect.gen(() => body(cached, stats)).pipe(
      Effect.provide(host),
      Effect.provideService(References.MinimumLogLevel, "Warning"),
      Effect.scoped,
    ),
  )
}
