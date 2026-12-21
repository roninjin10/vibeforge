#!/usr/bin/env node
// Explicit offline search. Only publish reusable pass descriptions, never edits.
import { execFileSync } from "node:child_process"
import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { parseArgs } from "node:util"
import { setTimeout as delay } from "node:timers/promises"
import { digest, fileHash, workflow } from "./cache.mjs"
import { proposals, next, score } from "./tuning.mjs"

const { positionals, values: opts } = parseArgs({allowPositionals: true, options: {
  ...Object.fromEntries(["state","family","runner","test","cases","epochs","pairs","agent","incremental"]
    .map(k => [k, {type:"string"}])),
  watch: {type:"boolean"},
}})
const epochs = Number(opts.epochs ?? 1), pairs = Number(opts.pairs ?? 5)
if (positionals.length !== 1 || !opts.runner || !opts.state || !Number.isSafeInteger(pairs) || pairs < 3 ||
    !Number.isSafeInteger(epochs) || epochs < 1 ||
    !(opts.family === "effects" && opts.cases || opts.family === "http" && opts.test))
  throw Error("tune.mjs ENTRY --family effects|http --runner FILE --state DIR [--test FILE] [--cases FILE] [--pairs 5] [--epochs 1] [--watch]")
const state = resolve(opts.state), runner = resolve(opts.runner), here = import.meta.dirname
mkdirSync(state, { recursive: true })
const version = digest(JSON.stringify(["tune.mjs","tuning.mjs","cache.mjs","flow.mjs"].map(f => fileHash(join(here,f)))))
function save(name, value) {
  const path = join(state, name + ".json"), temp = path + "." + process.pid
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n")
  renameSync(temp, path)
}
function run(bin, args, input) {
  return JSON.parse(execFileSync(bin, args, { input, encoding: "utf8", timeout: 600000,
    maxBuffer: 10485760, stdio: ["pipe", "pipe", "pipe"] }))
}
function propose(family, history) {
  const chain = next(family, history)
  if (!opts.agent || !chain) return { chain }
  const options = proposals(family, history).filter(c => !history.some(h => JSON.stringify(h.chain) === JSON.stringify(c)))
  const input = JSON.stringify({
    prompt: "Choose one untried optimization for the next profile. Higher throughput and lower compile and size ratios are good. Avoid individual route regressions. Return only JSON with a zero-based integer index.",
    options, history: history.map(({chain, result}) => ({chain, result})),
  })
  const choice = opts.agent === "fable"
    ? run("claude", ["-p","--model","fable","--tools","","--no-session-persistence","--output-format","text"], input)
    : run(resolve(opts.agent), [], input)
  if (!Number.isInteger(choice.index) || !options[choice.index]) throw Error("invalid proposal")
  return { chain: options[choice.index] }
}
function build(name, chain, trial) {
  save(name + "-passes", chain)
  const start = performance.now()
  const report = run(process.execPath, [join(here, "build.mjs"), resolve(positionals[0]),
    "--backend-samples", "3", "--trial", trial,
    "--state", join(state, "compiler"), "--out", join(state, name), "--passes", join(state, name + "-passes.json"),
    ...["test", "cases", "incremental"].flatMap(k => opts[k] ? ["--" + k, opts[k]] : [])])
  return { ...report.winner, controlId: report.baseline.id, wallMs: performance.now() - start,
    compileMs: report.winner.compileMs + (report.winner.nativeMs ?? 0) }
}
function verify(name, receipt) {
  if (fileHash(join(state, name)) !== receipt.id) throw Error("artifact changed during tuning")
}
async function cycle() {
  const history = []
  const trial = String(Date.now())
  const baseline = build("baseline", [], trial)
  let best = { chain: [], result: { utility: 1 } }
  for (let epoch = 0; epoch < epochs; epoch++) {
    if (!next(opts.family, history)) break
    let chain
    await workflow(join(state, "search"), version, async cache => {
      const key = [baseline.id, opts.family, opts.agent === "fable" ? "fable" : opts.agent && fileHash(resolve(opts.agent)),
        history.map(h => [h.chain, h.result])]
      chain = (await cache("propose", key, () => propose(opts.family, history))).chain
    })
    let candidate
    try {
      candidate = build("candidate", chain, trial)
    } catch (e) {
      history.push({chain, rejected: String(e.stderr ?? e.message).slice(-1000)})
      save("history", {baseline, history})
      continue
    }
    if (candidate.controlId !== baseline.id) throw Error("source or toolchain changed, discard this cycle")
    const samples = []
    for (let i = 0; i < pairs; i++) {
      const names = ["baseline", "candidate"]
      if (i % 2) names.reverse()
      const rates = names.map(n => run(runner, [join(state, n)]))
      samples.push(i % 2 ? rates.reverse() : rates)
    }
    verify("baseline", baseline)
    verify("candidate", candidate)
    const result = score(samples, baseline, candidate)
    const row = {chain, candidate, samples, result}
    history.push(row)
    if (result.accepted && result.utility > best.result.utility) best = row
    save("history", {baseline, history})
    console.log(JSON.stringify({epoch, chain, result}))
  }
  if (!history.some(h => h.result)) throw Error("no candidate passed verification, inspect history.json")
  // A fresh baseline comparison can demote the previous winner to [].
  save("passes", best.chain)
  console.log(JSON.stringify({ selected: best.chain }))
}
do {
  await cycle()
  if (opts.watch) await delay(60000)
} while (opts.watch)
