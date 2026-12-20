import {Action, Flow, Interpreter} from "@smthrs/flows"
import {NodeRuntime} from "@smthrs/platform-node"
import {Effect, Layer, References, Schema} from "effect"
import {spawnSync, execFileSync} from "node:child_process"
import {createHash} from "node:crypto"
import {mkdirSync, readFileSync, writeFileSync, renameSync} from "node:fs"
import {basename, resolve} from "node:path"
import {parseArgs} from "node:util"

const {values: opts, positionals: files} = parseArgs({allowPositionals:true, options:{
  pipeline:{type:"string",default:"extend"}, chain:{type:"string"}, agent:{type:"string"}, rounds:{type:"string"},
  state:{type:"string",default:".irforge"}, benchmark:{type:"string"}, trial:{type:"string",default:"1"}
}})
const rounds = Number(opts.rounds ?? (opts.agent ? 1 : 0))
if (!files.length || !Number.isSafeInteger(rounds) || rounds < 0 || (rounds && !opts.agent))
  throw Error("node forge.mjs [--chain FILE] [--agent EXE --rounds N] [--benchmark EXE] INPUT.ll ...")
if (!["replace","extend"].includes(opts.pipeline)) throw Error("pipeline must be replace or extend")
const state = resolve(opts.state)
mkdirSync(state, {recursive:true})
const read = p => readFileSync(p,"utf8")
const hash = x => createHash("sha256").update(x).digest("hex")
const toolId = p => hash(readFileSync(p))
const engine = resolve("build/irforge"), opt = read("build/llvm-bin").trim()+"/opt"
const version = hash([toolId(engine), toolId(import.meta.filename), toolId(opt),
  execFileSync(engine, ["--version"]), process.version].join("|"))
const prompt = read("neon.md")
const library = read("library/identities.chain").trim().split("\n")
const benchId = hash([resolve(opt,"../llc"),resolve(opt,"../clang"),"build/IRForge.so","bin/clang","bin/irforge-obj","bench/kernels.cpp"]
  .map(toolId).join("|"))
const write = (name, data) => {
  const path = resolve(state,name), temp = path+"."+process.pid+".tmp"
  writeFileSync(temp, data)
  renameSync(temp, path)
}

function invoke(cmd, args, input) {
  const r = spawnSync(cmd, args, {input, maxBuffer:128*1024*1024, timeout:600000, encoding:"utf8"})
  if (r.error) throw r.error
  if (r.status !== 0) throw Error(r.stderr || String(r.signal ?? r.status))
  return r
}

// Each call has immutable bytes as its input. Smithers stores completed calls
// across restarts. File paths and mutable output directories are never cache keys.
let ran = 0, calls = 0
function execute({kind, data}) {
  ++ran
  console.error("ran", kind, data.rule ?? "")
  if (kind === "agent" || kind === "benchmark")
    return invoke(data.exe, [], JSON.stringify(data.request)).stdout
  const input = Buffer.from(data.bytes,"base64")
  if (kind === "llvm") return invoke(opt, ["-S","-O3","-o","-","-"],input).stdout
  try {
    const {stdout,stderr} = invoke(engine, ["-", data.rule ?? ""], input)
    return JSON.stringify({ir:stdout, count:Number(stderr.match(/instructions=(\d+)/)[1]),
      rewrites:Number(stderr.match(/rewrites=(\d+)/)?.[1] ?? 0)})
  } catch (err) {
    if (kind === "apply" && /irforge: /.test(err.message)) return JSON.stringify({error:err.message.trim()})
    throw err
  }
}
const payload = {job:Schema.String}
const Step = Action.make("irforge/Step", {
  payload, success:Schema.String, idempotencyKey:({job})=>hash(job),
  fileBoundary:{readSet:[],writeSet:[],boundaryMode:"hard"}, implementationVersion:version
})
const Run = Flow.make("irforge/Run",{payload,success:Schema.String,body:input=>Step.call(input)})
const flows = Interpreter.layer(Run).pipe(
  Layer.provideMerge(Step.toLayer(({job})=>Effect.sync(()=>execute(JSON.parse(job))),{implementationVersion:version})),
  Layer.provideMerge(Action.layerImplementations),
  Layer.provideMerge(Action.layerCacheEnvironment({layers:[version],capabilities:{}}))
)
const host = NodeRuntime.layerHost({filename:state+"/engine.db",workspaceRoot:state,
  owner:{hostId:"irforge-"+process.pid}},flows)
function call(kind,data) {
  ++calls
  return Run.execute({job:JSON.stringify({kind,data})})
}
function external(kind,program,request) {
  const exe = resolve(program)
  return call(kind,{exe,id:toolId(exe),trial:opts.trial,request})
}

function validate(chain) {
  if (!Array.isArray(chain) || chain.length > 64 ||
      chain.some(r=>typeof r !== "string" || !r.trim() || r.length>2048 || /[^ -~]/.test(r)))
    throw Error("expected a JSON array of up to 64 single-line equations")
  return chain
}

function* evaluate(inputs, chain) {
  const modules = []
  for (const source of inputs) {
    let current = source
    const hits = []
    for (const rule of chain) {
      current = JSON.parse(yield* call("apply",{rule,bytes:Buffer.from(current.ir).toString("base64")}))
      if (current.error) return {error:current.error, rule}
      hits.push(current.rewrites)
    }
    modules.push({...current,hits})
  }
  return {modules,count:modules.reduce((n,m)=>n+m.count,0)}
}

function functions(ir) {
  const clean = ir.replace(/^\s*#dbg_.*$/gm,"").replace(/,? !dbg !\d+/g,"")
  return new Map([...clean.matchAll(/^define .*?@("[^"]+"|[^ (]+)\(.*?^}/gms)].map(m=>[m[1],m[0]]))
}
function gaps(current, llvm) {
  const out = [], frequency = {}
  for (const [i,m] of current.modules.entries()) {
    const reference = functions(llvm[i])
    for (const [name,body] of functions(m.ir)) {
      const after = reference.get(name)
      if (!after) continue
      const counts = s => [...s.matchAll(/^\s*%[^=\n]+ = (\w+)/gm)].map(x=>x[1])
      const removed = counts(body)
      const remaining = new Map()
      for (const op of counts(after)) remaining.set(op,(remaining.get(op) ?? 0)+1)
      const missing = removed.filter(op=>{
        const n = remaining.get(op) ?? 0
        if (n) remaining.set(op,n-1)
        return !n
      })
      for (const op of missing) frequency[op] = (frequency[op] ?? 0)+1
      if (missing.length) out.push({file:basename(files[i]),name,removed:missing.length,
        operations:[...new Set(missing)].slice(0,12),current:body.slice(0,1400),llvm:after.slice(0,900)})
    }
  }
  const focus = Object.entries(frequency)
    .filter(([op])=>["and","or","xor","add","sub","mul"].includes(op))
    .sort((a,b)=>b[1]-a[1])
  const rank = item => item.removed + (item.operations.includes(focus[0]?.[0]) ? 1000 : 0)
  return {focus, gaps:out.sort((a,b)=>rank(b)-rank(a)).slice(0,6)}
}
function* measure(chain, hashes) {
  const value = JSON.parse(yield* external("benchmark",opts.benchmark,
    {chain,files:files.map(p=>resolve(p)),hashes,version,benchId,pipeline:opts.pipeline}))
  if (value.correct !== true || ![value.compileMs,value.runtimeMs].every(n=>Number.isFinite(n)&&n>0))
    throw Error("benchmark must validate output and report positive compileMs and runtimeMs")
  return value
}
const dominates = (a,b) => a.compileMs <= b.compileMs && a.runtimeMs <= b.runtimeMs &&
  (a.compileMs < b.compileMs || a.runtimeMs < b.runtimeMs)

const loop = Effect.gen(function* () {
  const inputs = [], llvm = [], hashes = []
  for (const file of files) {
    const buffer = readFileSync(file), bytes = buffer.toString("base64")
    hashes.push(hash(buffer))
    inputs.push(JSON.parse(yield* call("read",{bytes})))
    llvm.push(yield* call("llvm",{bytes}))
  }
  let chain = validate(opts.chain ? read(opts.chain).split(/\r?\n/).filter(s=>s.trim()) : [])
  let best = yield* evaluate(inputs,chain)
  if (best.error) throw Error(best.error)
  let metrics = opts.benchmark ? yield* measure(chain, hashes) : null
  const baseline = {chain,metrics}
  const history = []
  for (let round=1;round<=rounds;round++) {
    const request = {prompt,pipeline:opts.pipeline,round,chain,metrics,count:best.count,library,...gaps(best,llvm),
      previous:history.slice(-3),samples:best.modules.slice(0,3).map(m=>m.ir.slice(0,1600))}
    const response = yield* external("agent",opts.agent,request)
    let proposed
    try { proposed = validate(JSON.parse(response)) }
    catch (err) { history.push({round,error:err.message}); continue }
    const candidate = yield* evaluate(inputs,proposed)
    if (candidate.error) { history.push({round,proposed,...candidate}); continue }
    if (opts.benchmark && proposed.length >= chain.length && candidate.modules.every((m,i)=>m.ir === best.modules[i].ir)) {
      history.push({round,proposed,accept:false,reason:"unchanged IR"})
      continue
    }
    const measured = opts.benchmark ? yield* measure(proposed, hashes) : null
    if (metrics?.checksum && measured.checksum !== metrics.checksum)
      throw Error("candidate checksum differs from incumbent")
    const delta = measured ? {compileMs:measured.compileMs-metrics.compileMs,
      runtimeMs:measured.runtimeMs-metrics.runtimeMs} : null
    if (delta && delta.compileMs*delta.runtimeMs < 0)
      delta.breakEvenRuns = Math.ceil(-delta.compileMs/delta.runtimeMs)
    const accept = measured ? dominates(measured,metrics) : candidate.count < best.count
    history.push({round,proposed,count:candidate.count,hits:candidate.modules.map(m=>m.hits),measured,delta,accept})
    if (accept) { chain = proposed; best = candidate; metrics = measured }
  }
  const report = {hashes,pipeline:opts.pipeline,baseline,chain,metrics,history,objective:metrics?"compile and runtime":"IR instruction count",
    input:inputs.map(m=>m.count),output:best.modules.map(m=>m.count),hits:best.modules.map(m=>m.hits),
    ...gaps(best,llvm)}
  best.modules.forEach((m,i)=>write(i+"-"+basename(files[i]).replace(/\.(ll|bc)$/,"")+".ll",m.ir))
  write("winner.chain",chain.map(s=>s+"\n").join(""))
  write("report.json",JSON.stringify(report,null,2)+"\n")
  console.log(JSON.stringify({...report,gaps:report.gaps.length,ran,calls}))
})
await Effect.runPromise(loop.pipe(Effect.provide(host),Effect.provideService(References.MinimumLogLevel,"Warning"),Effect.scoped))
