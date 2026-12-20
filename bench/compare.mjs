import {execFileSync} from "node:child_process"
import {readFileSync} from "node:fs"
import {createHash} from "node:crypto"
const file = "build/guillotine.bc"
const hashes = [createHash("sha256").update(readFileSync(file)).digest("hex")]
const library = readFileSync("library/identities.chain","utf8").trim().split("\n")
const variants = process.argv.includes("--direct") ? [
  ["llvm","llvm",[]], ["clang","clang",[]], ["replace","replace",library], ["direct","direct",library]
] : [
  ["llvm","llvm",[]], ["empty","replace",[]],
  process.argv.includes("--library")
    ? ["library","replace",library]
    : ["xor","replace",["i256 (xor 0 x) = x"]]
]
const results = {}
let checksum
for (let i=0;i<variants.length;i++) {
  for (const [name,pipeline,chain] of variants) {
    const input = JSON.stringify({files:[file],hashes,chain,pipeline})
    const r = JSON.parse(execFileSync("bench/kernels.mjs",[],{input}))
    checksum ??= r.checksum
    if (!r.correct || r.checksum !== checksum) throw Error("mismatch")
    results[name] ??= {compile:[],runtime:[]}
    results[name].compile.push(...r.compile)
    results[name].runtime.push(...r.runtime)
  }
  variants.push(variants.shift())
}
const median = ns => [...ns].sort((a,b)=>a-b)[Math.floor(ns.length/2)]
for (const result of Object.values(results)) {
  result.compileMs = median(result.compile)
  result.runtimeMs = median(result.runtime)
}
console.log(JSON.stringify({checksum,results},null,2))
