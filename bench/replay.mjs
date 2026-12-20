import {execFileSync} from "node:child_process"
import {readFileSync,mkdtempSync,rmSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
const [, ,bundle,stock,forge] = process.argv
if (!forge) throw Error("usage: node bench/replay.mjs BUNDLE STOCK_EXE FORGE_EXE")
const input = JSON.parse(readFileSync(bundle))
const temp = mkdtempSync(join(tmpdir(),"irforge-replay-"))
const path = join(temp,"result.json")
const variants = {stock,forge}, samples = {stock:[],forge:[]}
let digest
try {
  for (let i=0;i<10;i++) {
    const order = i%2 ? ["forge","stock"] : ["stock","forge"]
    for (const label of order) {
      rmSync(path,{force:true})
      execFileSync(variants[label],["--bundle",bundle,"--iterations","101","--warmup","5","--json",path])
      const r = JSON.parse(readFileSync(path))
      digest ??= r.state_digest
      if (!digest || digest !== r.state_digest || !r.transactions || r.transactions !== input.total_transactions ||
          r.exact_matches !== r.transactions || r.actual_gas_total !== input.total_gas_used ||
          r.expected_gas_total !== r.actual_gas_total || !(r.warm_median_ms > 0)) throw Error("parity check failed")
      samples[label].push(r.warm_median_ms)
    }
  }
  const median = a => { const sorted = [...a].sort((a,b)=>a-b); return (sorted[4]+sorted[5])/2 }
  console.log(JSON.stringify({transactions:input.total_transactions,gas:input.total_gas_used,digest,
    warmMedianMs:{stock:median(samples.stock),forge:median(samples.forge)},samples},null,2))
} finally { rmSync(temp,{recursive:true,force:true}) }
