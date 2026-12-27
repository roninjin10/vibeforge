#!/usr/bin/env node
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
  renameSync,
  copyFileSync,
  chmodSync,
  statSync,
} from "node:fs"
import { join, resolve, dirname, relative } from "node:path"
import { parseArgs, isDeepStrictEqual } from "node:util"
import { spawnSync } from "node:child_process"
import { createInterface } from "node:readline"
import { findProject, typescriptFor } from "./frontend.mjs"
import { project } from "./project.mjs"
import { workflow, digest, fileHash, record } from "./cache.mjs"

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    help: { type: "boolean", short: "h" },
    check: { type: "boolean" },
    serve: { type: "boolean" },
    "proof-cache": { type: "string" },
    out: { type: "string" },
    project: { type: "string" },
    direct: { type: "boolean" },
    ssse3: { type: "boolean" },
    map: { type: "boolean" },
    kernel: { type: "string" },
    state: { type: "string" },
    passes: { type: "string" },
    agent: { type: "string" },
    rounds: { type: "string" },
    trial: { type: "string" },
    cases: { type: "string" },
    test: { type: "string" },
    "allow-tested": { type: "boolean" },
    incremental: { type: "string" },
    bench: { type: "boolean" },
    "backend-samples": { type: "string" },
  },
})
if (o.help) {
  console.log(`Usage: node vibe/build.mjs ENTRY (--out FILE | --check) [options]

  --project FILE|DIR    Default: nearest tsconfig.json above ENTRY
  --check               Type-check and validate emit without building or running the application
  --out FILE            Write an x86-64 executable and FILE.json build report
  --cases FILE          Compare the bundle and binary on JSON argument lists
  --test EXECUTABLE     Run a trusted test suite with each binary
  --incremental ID      Reuse checks for a pinned toolchain and dependencies
  --state DIR           Change the project cache location
  --kernel EXPORT       Compile a pure int32 export to native code
  --direct              Skip Bun for a supported kernel
  --bench               Measure execution with --cases or --kernel

See vibe/README.md for sessions, passes, agents and benchmarking.`)
  process.exit(0)
}
if (o.check && Object.keys(o).some(k => !["check", "project", "kernel"].includes(k)))
  throw Error("--check accepts only ENTRY, --project and --kernel")
o.trial ??= "1"
const runs = Number(o["backend-samples"] ?? 1)
if (![1, 3, 5, 7].includes(runs)) throw Error("--backend-samples must be 1, 3, 5 or 7")
function timeBackend(output, emit) {
  const times = []
  for (let i = 0; i < runs; i++) {
    if (i) rmSync(output, { force: true })
    const start = performance.now()
    emit()
    times.push(performance.now() - start)
  }
  const median = [...times].sort((a,b) => a-b)[runs >> 1]
  return { median, times: runs > 1 ? times : undefined }
}
const rounds = Number(o.rounds ?? (o.agent ? 1 : 0))
if (positionals.length !== 1 || (!o.out && !o.check) || !Number.isInteger(rounds) || rounds < 0 || (rounds && !o.agent))
  throw Error(
    "vibe/build.mjs ENTRY (--out BINARY | --check) [--project tsconfig.json] [--kernel main] [--agent fable --rounds 2]",
  )
if (o.direct && !o.kernel) throw Error("--direct requires --kernel")
if (o.ssse3 && !o.map) throw Error("--ssse3 requires --map")
if (o.map && !o.kernel) throw Error("--map requires --kernel")
if (o.kernel && !/^[A-Za-z_$][\w$]*$/.test(o.kernel)) throw Error("invalid export")
const entry = resolve(positionals[0]),
  config = findProject(entry, o.project)
const root = dirname(config),
  state = resolve(o.state ?? join(root, ".irforge/vibe")),
  out = o.check ? null : resolve(o.out)
const here = import.meta.dirname,
  bun = process.env.X64_BUN ?? "bun"
const read = (p) => readFileSync(p, "utf8")
const json = (path) => {
  const input = read(path)
  try {
    return JSON.parse(input)
  } catch (error) {
    throw Error("invalid JSON in " + path + ": " + error.message)
  }
}
const cmd = (exe, args, opts = {}) => {
  const r = spawnSync(exe, args, { encoding: "utf8", maxBuffer: 96 * 1024 * 1024, timeout: 180000, ...opts })
  if (r.error?.code === "ENOENT" && exe === bun)
    throw Error("Bun not found. Install x64 Bun 1.5+ or set X64_BUN to its absolute path.")
  if (r.error) throw r.error
  if (r.status !== 0) throw Error(exe + " failed " + (r.signal ?? r.status) + " " + r.stderr.slice(-3000))
  return r.stdout
}
// A session owns exactly one immutable toolchain, project and set of options.
// The line protocol deliberately has no network listener.
if (o.serve && !o.incremental) throw Error("--serve requires --incremental TOOLCHAIN_ID")
const session = o.serve ? { stores: new Map() } : undefined

async function buildOnce(ensure = false) {
  const start = performance.now()
  if (!["darwin", "linux"].includes(process.platform)) throw Error("supported hosts: macOS and Linux")
  const frontend = { reused: false }
  const info = await project(entry, config, o.kernel, o.incremental && { state, id: o.incremental, frontend, session })
  frontend.kind = info.vibelang ? "vibelang" : "typescript"
  const checkedAt = performance.now()
  const { emitAssembly, evaluate, prove, cost, validate, simplify, propose } = o.kernel ? await import("./native.mjs") : {}
  const { emitBlocks } = o.map ? await import("./vector.mjs") : {}
  if (o.kernel) validate(info.expr)
  if (o.check) return {
    checked: true, entry: relative(root, entry), project: config, files: info.sources.map(f => f.name),
    typescript: info.typescript, vibelang: info.vibelang, plugins: info.plugins,
  }
  const outputs = [out, out + ".json"]
  const protectedPaths = new Set([
    entry, config, join(root, "package.json"), join(root, "vibe.config.json"),
    ...info.sources.map(s => resolve(root, s.name)),
    ...info.declarations.map(name => resolve(root, name)),
    ...info.extends.map(name => resolve(root, name)),
    ...[o.cases, o.test, o.passes, o.agent !== "fable" && o.agent].filter(Boolean).map(name => resolve(name)),
  ])
  if (outputs.some(p => protectedPaths.has(p)))
    throw Error("refusing to overwrite a compiler input")
  if (outputs.some(p => existsSync(p) && !statSync(p).isFile()))
    throw Error("output and build report must be regular files")
  const seed = o.passes ? json(o.passes) : []
  const inputs = o.cases ? json(o.cases) : []
  if (!Array.isArray(inputs) || inputs.some((c) => !Array.isArray(c) || c.some((x) => typeof x !== "string")))
    throw Error("cases must be an array of argv arrays")
  const allowEdits = Boolean(o["allow-tested"] && o.test && inputs.length > 0 && !o.kernel)
  if (o["allow-tested"] && !allowEdits)
    throw Error("test-only rewrites require a general program, --test and --cases")
  if (o.bench && !o.kernel && !inputs.length) throw Error("--bench needs --cases for general programs")
  const test = o.test ? resolve(o.test) : null
  function detect() {
    const [arch, bunVersion, revision] = o.direct
      ? [null, "node", process.version]
      : cmd(bun, ["-e", "console.log(process.arch, Bun.version, Bun.revision)"]).trim().split(" ", 3)
    if (!o.direct) {
      const [major, minor] = (bunVersion ?? "").split(".").map(Number)
      if (arch !== "x64" || !(major > 1 || (major === 1 && minor >= 5)))
        throw Error("set X64_BUN to an x64 Bun 1.5+ executable")
    }
    const toolchain = [
      process.platform,
      process.version,
      bunVersion + "+" + revision,
      ...(o.kernel ? [cmd("clang", ["--version"]), cmd(process.env.VIBE_Z3 ?? "z3", ["--version"])] : []),
    ]
    return toolchain
  }
  const toolchain = session ? session.toolchain ??= detect() : detect()
  const version = digest(
    JSON.stringify([
      toolchain,
      ...["build.mjs", "flow.mjs", "cache.mjs", "project.mjs", "frontend.mjs", "effects.mjs", "http.mjs", "reduce.cc", "reduce.smt2", "island.js", ...(o.kernel ? ["native.mjs", "vector.mjs", "driver.c"] : [])].map((f) =>
        fileHash(join(here, f)),
      ),
    ]),
  )
  const prompt = read(join(here, "fable.md"))
  const suiteKey = digest(JSON.stringify([inputs, test && fileHash(test), o.trial]))

  if (ensure && (o.agent || o.test || o.bench || o.cases))
    throw Error("ensure cannot skip explicit tests, measurements or agent work")
  const signature = session && digest(JSON.stringify([version, seed, suiteKey, info]))
  if (ensure && session.last?.signature === signature) {
    const { report, manifest } = session.last
    if (outputs.every(p => existsSync(p)) && fileHash(out) === report.winner.id &&
        fileHash(out + ".json") === manifest && (statSync(out).mode & 0o111)) {
      return { ...report, ensured: true, frontend, proofHits: 0, cache: { calls: 0, executed: [], replayed: 0 },
        phases: { frontendMs: checkedAt - start }, elapsedMs: performance.now() - start }
    }
  }
  const samples = [-2147483648, -2147483647, -123, -1, 0, 1, 7, 31, 32, 123, 2147483646, 2147483647]
  let rng = 42
  for (let i = 0; i < 512; i++) samples.push((rng = (Math.imul(rng, 1664525) + 1013904223) | 0))
  if (o.map) samples.push(-1, 0, 1)
  if (o.kernel) inputs.unshift(samples.map(String))
  const temp = mkdtempSync(join(root, ".irforge-stage-"))
  const platformFlags = process.platform === "darwin" ? ["-arch", "x86_64"] : ["-m64"]
  const blobDir = join(state, "objects")
  mkdirSync(blobDir, { recursive: true })
  const staged = join(temp, "output")
  const put = (file, data) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  const compare = (a, b) => {
    if (!isDeepStrictEqual(a, b)) throw Error("observable output differs from the original program")
  }
  function runCases(exe, args, capture) {
    return inputs.map((c) => {
      const r = spawnSync(exe, [...args, ...c], {
        cwd: root,
        encoding: "buffer",
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
      })
      if (r.error || r.signal) throw Error("execution failed: " + (r.error ?? r.signal))
      capture?.(c, r.stdout)
      return [r.status, digest(r.stdout), digest(r.stderr)]
    })
  }
  function measure(path) {
    if (!o.bench || !inputs.length) return null
    const times = []
    for (let i = 0; i < 6; i++) {
      const t = performance.now()
      runCases(path, [])
      if (i) times.push(performance.now() - t)
    }
    return times.sort((a, b) => a - b)[2]
  }

  async function runtime(cache, artifact) {
    if (!o.bench || !inputs.length) return null
    return await cache("benchmark", [artifact.id, suiteKey, inputs], () => measure(artifact.path))
  }

  function bundle(modules, flags) {
    for (const m of modules) {
      if (["__irforge_bundle.mjs", "__irforge_entry.mjs"].includes(m.path))
        throw Error("reserved output name " + m.path)
      put(join(temp, m.path), m.js)
    }
    let input = info.entry
    if (o.kernel) {
      input = "__irforge_entry.mjs"
      put(
        join(temp, input),
        "import { " +
          o.kernel +
          " as call } from " +
          JSON.stringify("./" + info.entry) +
          "; for (const a of process.argv.slice(2)) console.log(call(Number(a)|0));",
      )
    }
    if (o.direct) return join(temp, input)
    const output = join(temp, "__irforge_bundle.mjs")
    cmd(
      bun,
      [
        "build",
        "./" + input,
        "--target=bun",
        "--outfile",
        output,
        ...(flags.includes("minify") ? ["--minify"] : []),
      ],
      { cwd: temp },
    )
    return output
  }
  async function compile(cache, expr, modules, flags, prebuilt) {
    const assembly = expr !== undefined ? emitAssembly(expr) + (o.map ? emitBlocks(expr, { ssse3: o.ssse3 }) : "") : undefined
    const js = assembly ? null : (prebuilt ?? bundle(modules, flags))
    const source = assembly ?? read(js)
    const key = { state, source: digest(source), flags, runs, trial: runs > 1 ? o.trial : null, kind: assembly ? "x86" : "aot" }
    let built
    function emit() {
      if (assembly) {
        put(join(temp, "program.S"), assembly)
        cmd("clang", [
          ...platformFlags, "-Os", ...(o.map ? ["-DVIBE_MAP"] : []),
          join(here, "driver.c"), join(temp, "program.S"), "-o", staged,
        ])
      } else {
        cmd(
          bun,
          [
            "compile",
            "--no-script",
            "./__irforge_bundle.mjs",
            "--outfile",
            staged,
            ...(flags.includes("trim") ? ["--trim"] : []),
          ],
          { cwd: temp },
        )
      }
    }
    function build() {
      const {median: compileMs, times: backendSamplesMs} = timeBackend(staged, emit)
      if (!/x86[-_]64/.test(cmd("file", ["-b", staged]))) throw Error("wrong target architecture")
      const id = fileHash(staged),
        path = join(blobDir, id)
      try {
        renameSync(staged, path)
      } catch (error) {
        if (error.code !== "EXDEV") throw error
        // Publish atomically even when --state lives on another filesystem.
        const dir = mkdtempSync(join(blobDir, "incoming-"))
        try {
          const incoming = join(dir, id)
          copyFileSync(staged, incoming)
          renameSync(incoming, path)
        } finally {
          rmSync(dir, { recursive: true, force: true })
        }
        rmSync(staged)
      }
      built = id
      return { id, compileMs, backendSamplesMs, bytes: statSync(path).size, backend: key.kind }
    }
    const receipt = await cache(key.kind, key, build)
    let path = join(blobDir, receipt.id)
    if (built !== receipt.id && (!existsSync(path) || fileHash(path) !== receipt.id)) {
      // Rehydrate an evicted or damaged artifact from the current validated inputs.
      const repaired = build()
      path = join(blobDir, repaired.id)
      return { path, ...repaired }
    }
    return { path, ...receipt }
  }
  // Only proven positive obligations can cross application or workflow versions.
  const proofRoot = resolve(o["proof-cache"] ?? join(state, "proofs"))
  let proofHits = 0
  async function equivalent(cache, lhs, rhs) {
    const key = digest(JSON.stringify([fileHash(join(here, "native.mjs")), toolchain.at(-1), lhs, rhs]))
    const receipt = record(proofRoot, key)
    if (receipt.read()?.proved === true) {
      proofHits++
      return { ok: true }
    }
    // Timeouts, spawn failures and unknown verdicts say nothing about the
    // obligation. Keep only proofs and counterexamples the oracle confirms.
    const conclusive = ({ ok, counterexample: x }) =>
      ok || (x !== undefined && evaluate(lhs, x) !== evaluate(rhs, x))
    const result = await cache("proof", [lhs, rhs], () => prove(lhs, rhs), conclusive)
    if (result.ok) receipt.write({ proved: true })
    return result
  }
  async function transform(cache, passes) {
    if (!Array.isArray(passes) || passes.length > 32) throw Error("expected up to 32 passes")
    let expr = info.expr, nativeMs = 0, nativeSamplesMs
    const modules = passes.length ? structuredClone(info.modules) : info.modules,
      flags = [],
      evidence = []
    for (const pass of passes) {
      if (pass?.kind === "expr" && expr !== undefined) {
        const result = await equivalent(cache, expr, pass.value)
        if (!result.ok) throw Error("unproved transformation: " + result.reason)
        expr = pass.value
        evidence.push("int32 equivalence")
      } else if (pass?.kind === "http" && !o.kernel && test && modules.length === 1) {
        const { lowerHttp } = await import("./http.mjs")
        const ts = typescriptFor(config)
        let island
        if (pass.features?.includes("decode")) {
          const solver = process.env.VIBE_Z3 ?? "z3"
          const lemmas = join(here, "reduce.smt2")
          const key = digest(JSON.stringify(["reduce", fileHash(lemmas), fileHash(join(here, "reduce.cc")),
            cmd(solver, ["--version"])]))
          const proof = record(proofRoot, key)
          if (proof.read()?.proved) proofHits++
          else {
            const checks = cmd(solver, [lemmas]).trim().split(/\s+/)
            if (checks.length !== 4 || checks.some(c => c !== "unsat")) throw Error("unproved reduction lemmas")
            proof.write({ proved: true })
          }
          evidence.push("Z3 byte intervals, digit and sum bounds only")
          const flags = [...platformFlags, "-O3", "-std=c++17", "-fPIC",
            ...(process.platform === "darwin" ? ["-dynamiclib", "-Wl,-install_name,@rpath/projection.dylib"] : ["-shared"])]
          const library = await cache("native-island", [cmd("clang++", ["--version"]), flags, runs, runs > 1 ? o.trial : null], () => {
            const lib = join(temp, "projection")
            const { median, times } = timeBackend(lib, () =>
              cmd("clang++", [...flags, join(here, "reduce.cc"), "-o", lib]))
            return { image: readFileSync(lib).toString("base64"), ms: median, times }
          })
          nativeMs += library.ms
          nativeSamplesMs = library.times
          island = read(join(here, "island.js")).replace("__IR_IMAGE__", library.image)
        }
        const m = modules[0]
        const lowered = await cache("http", [ts.version, digest(m.js), pass.features, island && digest(island)],
          () => lowerHttp(ts, m.js, pass.features, island))
        m.js = lowered.js
        evidence.push("Hono application suite " + JSON.stringify(lowered.counts))
      } else if (pass?.kind === "effects" && !o.kernel && inputs.length && modules.length === 1) {
        const { lowerEffects } = await import("./effects.mjs")
        const ts = typescriptFor(config)
        const m = modules[0]
        const result = await cache("effects", [ts.version, digest(m.js)], () => lowerEffects(ts, m.js))
        m.js = result.js
        evidence.push(result.uses + " closed synchronous calls, differential tests only")
      } else if (pass?.kind === "edit" && allowEdits) {
        const m = modules.find((m) => m.path === pass.path)
        if (
          !m ||
          typeof pass.before !== "string" ||
          !pass.before ||
          typeof pass.after !== "string" ||
          m.js.split(pass.before).length !== 2
        )
          throw Error("edit must match exactly once")
        m.js = await cache("edit", [digest(m.js), pass], () => m.js.replace(pass.before, () => pass.after))
        evidence.push("suite and differential tests only")
      } else if (["trim", "minify"].includes(pass?.kind) && !o.kernel && inputs.length) {
        if (flags.includes(pass.kind)) throw Error("duplicate option")
        flags.push(pass.kind)
        evidence.push("differential tests only")
      } else throw Error("unsupported or disabled pass")
    }
    let optimization
    if (expr !== undefined) {
      const folded = simplify(expr)
      const proposal = propose(folded, { packed: o.map })
      if (!isDeepStrictEqual(folded, proposal)) {
        const result = await equivalent(cache, expr, proposal)
        if (result.ok) {
          optimization = { before: cost(expr), value: proposal, proof: "int32 equivalence" }
          expr = proposal
        }
      }
      if (!optimization && !isDeepStrictEqual(expr, folded)) {
        const result = await equivalent(cache, expr, folded)
        if (!result.ok) throw Error("backend simplification unproved: " + result.reason)
        expr = folded
      }
    }
    return { expr, modules, flags, evidence, optimization, nativeMs, nativeSamplesMs }
  }
  let completed
  async function main(cache, stats) {
    const original = bundle(info.modules, [])
    const bundledAt = performance.now()
    let packed
    const expected = runCases(o.direct ? process.execPath : bun, [original], (args, stdout) => {
      if (o.map && args === inputs[0]) {
        const values = stdout.toString().trim().split("\n").map(Number)
        if (values.length !== samples.length || values.some(v => (v | 0) !== v)) throw Error("invalid kernel output")
        packed = Buffer.from(Int32Array.from(values).buffer)
      }
    })
    if (expected.some(([status]) => status !== 0)) throw Error("original program failed a differential case")

    const control = o.direct ? null : await compile(cache, undefined, info.modules, [], original)
    function verify(path) {
      compare(runCases(path, []), expected)
      if (test) cmd(test, [path], { cwd: root })
    }
    if (control) {
      verify(control.path)
      control.runtimeMs = await runtime(cache, control)
    }
    async function evaluate(chain) {
      const { expr, modules, flags, evidence, optimization, nativeMs, nativeSamplesMs } = await transform(cache, chain)
      const result = !chain.length && !o.kernel ? control : await compile(cache, expr, modules, flags)
      if (result.id !== control?.id) verify(result.path)
      if (o.map) {
        // The text interface has just been checked against JavaScript. Compare
        // the actual packed output to that same reference, including the tail.
        const actual = cmd(result.path, ["--binary"], {
          encoding: "buffer", input: Buffer.from(Int32Array.from(samples).buffer),
        })
        compare(actual, packed)
      }
      return {
        ...result,
        nativeMs,
        nativeSamplesMs,
        chain,
        evidence,
        optimization,
        cost: expr === undefined ? null : cost(expr),
        runtimeMs: await runtime(cache, result),
      }
    }
    let best = await evaluate(seed)
    const history = []
    const publicInfo = ({ path, ...metrics }) => metrics
    for (let round = 1; round <= rounds; round++) {
      const request = {
        prompt,
        round,
        program: info,
        allowEdits: !!allowEdits,
        httpSuite: Boolean(test && !o.kernel),
        cases: inputs.length,
        kernel: o.kernel,
        incumbent: publicInfo(best),
        history: history.slice(-3),
      }
      const fable = o.agent === "fable"
      const agent = fable ? "claude" : resolve(o.agent)
      const answer = await cache("agent", [request, suiteKey, fable ? "fable" : fileHash(agent)], () => {
        const raw = cmd(
          agent,
          fable
            ? [
                "-p",
                "--model",
                "fable",
                "--effort",
                "low",
                "--tools",
                "",
                "--no-session-persistence",
                "--output-format",
                "json",
              ]
            : [],
          { input: JSON.stringify(request), cwd: temp },
        )
        if (!fable) return { text: raw }
        const r = JSON.parse(raw)
        if (r.is_error) throw Error(r.result)
        return { text: r.result, models: Object.keys(r.modelUsage ?? {}) }
      })
      let chain
      try {
        chain = JSON.parse(answer.text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))
        const next = await evaluate(chain)
        const cheaperChain = next.id === best.id && chain.length < best.chain.length
        const better =
          cheaperChain ||
          next.bytes < best.bytes ||
          (next.bytes === best.bytes &&
            (next.cost < best.cost || (next.runtimeMs && next.runtimeMs < best.runtimeMs)))
        const accepted = Boolean(better) && (!best.runtimeMs || next.runtimeMs <= best.runtimeMs)
        history.push({ round, models: answer.models, ...publicInfo(next), accepted })
        if (accepted) best = next
      } catch (e) {
        history.push({ round, models: answer.models, chain, rejected: String(e.message).slice(0, 600) })
      }
    }
    const report = {
      vibelang: info.vibelang,
      typescript: info.typescript,
      target: "x86_64-" + process.platform,
      map: o.map ? (o.ssse3 ? "ssse3" : "sse2") : null,
      entry: relative(root, entry),
      plugins: info.plugins,
      files: info.sources.map((m) => m.name),
      toolchain,
      baseline: control && publicInfo(control),
      winner: publicInfo(best),
      cases: inputs.length,
      suite: !!test,
      history,
      frontend,
      phases: { frontendMs: checkedAt - start, prepareMs: bundledAt - checkedAt,
        evaluateMs: performance.now() - bundledAt },
      proofHits,
      cache: stats,
      elapsedMs: performance.now() - start,
    }
    mkdirSync(dirname(out), { recursive: true })
    const dest = out + "." + process.pid + ".tmp"
    copyFileSync(best.path, dest)
    chmodSync(dest, 0o755)
    renameSync(dest, out)
    writeFileSync(dest + ".json", JSON.stringify(report, null, 2) + "\n")
    renameSync(dest + ".json", out + ".json")
    completed = report
    if (session) session.last = { signature, report, manifest: fileHash(out + ".json") }
  }
  try {
    await workflow(state, version, main, session)
    return completed
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

if (session) {
  try {
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      try {
        const action = JSON.parse(line).action
        if (action === "close") break
        if (!["build", "ensure"].includes(action)) throw Error("expected build, ensure or close")
        console.log(JSON.stringify(await buildOnce(action === "ensure")))
      } catch (error) {
        console.log(JSON.stringify({ error: error.message }))
      }
    }
  } finally {
    for (const store of session.stores.values()) await store.dispose()
  }
} else console.log(JSON.stringify(await buildOnce()))
