// Same proven expression and vector emitter used by --kernel channels --map.
// Link the loop into a timer so there is no subprocess or pipe in the sample.
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { project } from "../../vibe/project.mjs"
import { propose, prove, simplify } from "../../vibe/native.mjs"
import { emitBlocks } from "../../vibe/vector.mjs"

const dir = resolve(process.argv[2])
const {expr} = await project(resolve(dir,"words.ts"), resolve(dir,"kernel.json"), "channels")
const candidate = propose(simplify(expr), {packed:true})
if (!(await prove(expr,candidate)).ok) throw Error("unproved channel conversion")
writeFileSync(resolve(dir,"channels.S"), emitBlocks(candidate, {ssse3:true}))
