import {test} from "node:test"
import assert from "node:assert/strict"
import {spawnSync} from "node:child_process"
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join,resolve} from "node:path"

function run(exe,args,options={}) {
  const r = spawnSync(exe,args,{encoding:"utf8",...options})
  assert.equal(r.status,0,String(r.error ?? r.stderr))
  return r
}
function temp(t) {
  const d = mkdtempSync(join(tmpdir(),"irforge-tests-"))
  t.after(()=>rmSync(d,{recursive:true,force:true}))
  return d
}
const input = "examples/mix.ll"
const eq = "i32 (xor (xor x y) y) = x"
const apply = (rule,ir) => run("build/irforge",["-",rule],{input:ir}).stdout
const env = {...process.env,IRFORGE_CHAIN:resolve("examples/basic.chain")}

test("empty chain is identity, proof steps compose, order matters",()=>{
  const ir = readFileSync(input,"utf8")
  assert.match(apply("",ir),/add i32/)
  assert.match(apply(readFileSync(env.IRFORGE_CHAIN,"utf8"),ir),/ret i32 %x/)
  const expose = "i32 (add x 0) = (or x 0)"
  const fold = "i32 (or x 0) = x"
  assert.match(apply(expose+"\n"+fold,ir),/ret i32 %b/)
  assert.match(apply(fold+"\n"+expose,ir),/or i32/)
})
test("rejects invalid intermediate lemmas, constants, malformed input and unsupported semantics",()=>{
  for (const rule of ["i32 (add x 0) = y","i8 (add x 256) = x","i32 (udiv x x) = 1",
    "i32 (add x 0) = 0 = x","i32 (add x 0) = x extra","i32 (xor x y) = x"]) {
    const r = spawnSync("build/irforge",[input,eq+"\n"+rule],{encoding:"utf8"})
    assert.equal(r.status,1)
    assert.equal(r.stdout,"")
    assert.match(r.stderr,/irforge:/)
  }
  assert.equal(spawnSync("build/irforge",["-"],{input:"bad IR"}).status,1)
})
test("flags, poison, undef, widths, shared uses and single-use leaves",()=>{
  const ir = readFileSync(input,"utf8")
  const fold = "i32 (add x 0) = x"
  assert.match(apply(fold,ir.replace("add i32","add nuw i32")),/add nuw/)
  assert.match(apply(eq,ir.replaceAll("noundef ","")),/xor i32/)
  for (const v of ["poison","undef"]) {
    const code = "define i32 @f(){ %t = xor i32 "+v+", "+v+"\n ret i32 %t }"
    assert.match(apply("i32 (xor x x) = 0",code),/xor i32/)
  }
  assert.match(apply("i64 (add x 0) = x",ir),/add i32/)
  assert.match(apply(eq,ir.replace("%b, 0","%b, %a")),/add i32 %x, %a/)
  assert.match(apply(fold,ir.replaceAll("noundef ","")),/ret i32 %b/)
})
test("native opt and Clang plugins, bitcode and invalid rule failure",t=>{
  const d=temp(t), bc=join(d,"test.bc")
  const r=run("bin/opt",["-passes=irforge",input,"-o",bc],{env})
  assert.match(r.stderr,/rewrites=1/)
  assert.match(run("build/irforge",[bc]).stdout,/ret i32 %x/)
  assert.match(run("bin/clang",["-O3","-c",input,"-o",join(d,"mix.o")],{env}).stderr,/rewrites=1/)
  const bad=join(d,"bad")
  writeFileSync(bad,"i32 (add x 0) = 4")
  const invalid=spawnSync("bin/opt",["-passes=irforge",input,"-disable-output"],
    {env:{...env,IRFORGE_CHAIN:bad},encoding:"utf8"})
  assert.notEqual(invalid.status,0)
  assert.match(invalid.stderr,/counterexample/)
})
test("Smithers resumes proposals, rejects false rule, isolates input changes",t=>{
  const d=temp(t), second=join(d,"two.ll")
  const ir=readFileSync(input,"utf8")
  writeFileSync(second,ir.replace("@mix","@two"))
  const args=["forge.mjs","--state",d,"--agent","examples/propose.mjs","--rounds","3",input,second]
  const first=JSON.parse(run("node",args).stdout)
  assert.deepEqual(first.output,[1,1])
  assert.match(first.history[1].error,/counterexample/)
  assert.equal(JSON.parse(run("node",args).stdout).ran,0)
  writeFileSync(second,ir.replace("@mix","@three"))
  const next=JSON.parse(run("node",args).stdout)
  assert.ok(next.ran>0 && next.ran<first.ran)
  assert.match(readFileSync(join(d,"1-two.ll"),"utf8"),/@three/)
})
test("LLVM gaps and measured tradeoffs reach a later agent",t=>{
  const d=temp(t), agent=join(d,"agent"), bench=join(d,"bench")
  writeFileSync(agent,`#!/usr/bin/env node
const data=JSON.parse(require("fs").readFileSync(0))
if(!data.gaps.some(g=>g.operations.includes("xor")) || !data.prompt.includes("LLVM")) process.exit(2)
if(data.round===2 && data.previous[0].measured.runtimeMs!==8) process.exit(3)
console.log(JSON.stringify(data.round===1?["${eq}"]:["i32 (add x 0) = x"]))
`,{mode:0o755})
  writeFileSync(bench,`#!/usr/bin/env node
const r=JSON.parse(require("fs").readFileSync(0)).chain[0]
console.log(JSON.stringify({correct:true,compileMs:r?(r.includes("xor")?12:9):10,runtimeMs:r?8:10}))
`,{mode:0o755})
  const result=JSON.parse(run("node",["forge.mjs","--state",d,"--agent",agent,"--rounds","2","--benchmark",bench,input]).stdout)
  assert.deepEqual(result.history.map(h=>h.accept),[false,true])
})
test("Neon adapter forwards the ranked gap and accepts a full replacement chain offline",t=>{
  const d=temp(t)
  writeFileSync(join(d,"agy"),`#!/usr/bin/env node
const data=JSON.parse(process.argv.at(-1))
if(!process.argv.includes("gemini-4-neon-high") || data.focus[0][0]!=="xor" ||
   data.focus[0][1]!==2 || !data.gaps[0].llvm.includes("ret i32 %x")) process.exit(1)
console.log(JSON.stringify(["${eq}"]))
`,{mode:0o755})
  const r=run("node",["forge.mjs","--agent","bin/neon","--state",d,input],
    {env:{...process.env,PATH:d+":"+process.env.PATH}})
  assert.deepEqual(JSON.parse(r.stdout).output,[2])
})

test("candidate masks preserve reachability, new RHS roots and the 64th rule", () => {
  const ir = `define i32 @f(i32 %x) {
entry:
  %a = add i32 %x, 0
  ret i32 %a
dead:
  %b = add i32 %x, 0
  ret i32 %b
}`
  const chain = [...Array(62).fill("i64 (or x 0) = x"), "i32 (add x 0) = (or x 0)", "i32 (or x 0) = x"]
  const result = apply(chain.join("\n"), ir)
  assert.match(result, /ret i32 %x/)
  assert.match(result, /%b = add i32 %x, 0/)
  assert.match(apply([...Array(63).fill("i64 (or x 0) = x"), "i32 (add x 0) = x"].join("\n"), ir), /ret i32 %x/)
})

test("a failing lemma in a mixed-width proof batch rejects the entire chain", () => {
  const chain = ["i32 (add x 0) = x", "i64 (sub x 0) = x = 0 = x", "i8 (or x 0) = x"]
  const r = spawnSync("build/irforge", [input, chain.join("\n")], { encoding: "utf8" })
  assert.equal(r.status, 1)
  assert.equal(r.stdout, "")
  assert.match(r.stderr, /equality 2 counterexample/)
  assert.doesNotMatch(r.stderr, /rewrites=/)
})

test("direct object emission runs the proved chain and preserves output on rejection", t => {
  const d = temp(t), out = join(d, "candidate.o")
  const args = ["ir", input, out]
  const direct = {...env, IRFORGE_PIPELINE:"direct"}
  assert.match(run("bin/irforge-obj", args, {env:direct}).stderr, /rewrites=1/)
  const original = readFileSync(out)
  const invalid = join(d,"false.chain")
  writeFileSync(invalid, "i32 (add x 0) = 1")
  const r = spawnSync("bin/irforge-obj", args, {env:{...direct, IRFORGE_CHAIN:invalid}, encoding:"utf8"})
  assert.equal(r.status, 1)
  assert.match(r.stderr, /counterexample/)
  assert.deepEqual(readFileSync(out), original)
  const main = join(d, "main.c")
  writeFileSync(main, "extern int mix(int,int); int main(void){return mix(7,5)!=7;}")
  run("cc", [main, out, "-o", join(d, "run")])
  run(join(d, "run"), [])
})
