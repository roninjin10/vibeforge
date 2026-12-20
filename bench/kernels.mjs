#!/usr/bin/env node
import {execFileSync} from "node:child_process"
import {createHash} from "node:crypto"
import {readFileSync,writeFileSync,mkdtempSync,rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
const {files,hashes,chain,pipeline="extend"} = JSON.parse(readFileSync(0,"utf8"))
if (files.length !== 1 || createHash("sha256").update(readFileSync(files[0])).digest("hex") !== hashes[0])
  throw Error("expected one unchanged Guillotine kernels module")
const temp = mkdtempSync(join(tmpdir(),"irforge-"))
const run = (exe,args,env=process.env) => execFileSync(exe,args,{env,encoding:"utf8",stdio:["ignore","pipe","pipe"]})
const median = ns => [...ns].sort((a,b)=>a-b)[Math.floor(ns.length/2)]
try {
  const chainFile = temp+"/rules", object = temp+"/kernels.o", exe = temp+"/run"
  writeFileSync(chainFile,chain.join("\n"))
  const compile = [], runtime = []
  let checksum
  for (let i=0;i<6;i++) {
    const start = performance.now()
    run("bin/irforge-obj",["ir",files[0],object],{...process.env,IRFORGE_PIPELINE:pipeline,IRFORGE_CHAIN:chain.length ? chainFile : ""})
    if (i) compile.push(performance.now()-start)
    run(process.env.CXX || "c++",["-O3","-std=c++17","bench/kernels.cpp",object,"-o",exe])
    const [ms,value] = run(exe,[]).trim().split(" ")
    checksum ??= value
    if (!value || value !== checksum) throw Error("checksum mismatch")
    if (i) runtime.push(Number(ms))
  }
  console.log(JSON.stringify({correct:true,compileMs:median(compile),runtimeMs:median(runtime),checksum,compile,runtime}))
} finally { rmSync(temp,{recursive:true,force:true}) }
