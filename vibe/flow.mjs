import { Action, Flow, Interpreter } from "@smthrs/flows"
import { NodeRuntime } from "@smthrs/platform-node"
import { Cause, Effect, Exit, Layer, ManagedRuntime, References, Schema } from "effect"
import { join } from "node:path"

export function openStore(state, version) {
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
  const runtime = ManagedRuntime.make(host.pipe(Layer.provide(Layer.succeed(References.MinimumLogLevel, "Warn"))))
  return {
    async get(kind, key, compute, stats) {
      pending.set(key, () => {
        stats.executed.push(kind)
        return compute()
      })
      try {
        const result = await runtime.runPromiseExit(
          run.execute({ kind, key }).pipe(
            Effect.provideService(References.MinimumLogLevel, "Warn"),
            Effect.scoped,
          ),
        )
        if (Exit.isFailure(result)) throw Error(Cause.pretty(result.cause))
        return result.value
      } finally {
        pending.delete(key)
      }
    },
    dispose: () => runtime.dispose(),
  }
}
