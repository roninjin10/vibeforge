import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { emitAssembly, evaluate } from "./native.mjs"

test("assembled SysV code agrees with the JavaScript oracle, including register spills", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "irforge-codegen-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let seed = 147
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0)
  const ops = ["add", "sub", "mul", "xor", "and", "or", "shl", "shr", "ushr", "rol", "bswap"]
  const generate = (d) => {
    if (!d) return random() % 3 ? "x" : random() | 0
    const op = ops[random() % ops.length]
    return op === "bswap" ? [op, generate(d - 1)] : [op, generate(d - 1), generate(d - 1)]
  }
  const exprs = Array.from({ length: 100 }, () => generate(1 + (random() % 6)))
  let deep = 0
  function tree(d) {
    return d ? ["sub", tree(d - 1), tree(d - 1)] : ["xor", "x", ++deep]
  }
  exprs.push(tree(8), ["rol", "x", "x"], ["bswap", "x"], ["sub", "x", -2147483648],
    ["add", ["mul", "x", 9], -2147483648])
  let source = ""
  let c = "#include <stdio.h>\n#include <stdint.h>\n"
  const inputs = [
    0,
    1,
    -1,
    31,
    32,
    33,
    -2147483648,
    2147483647,
    ...Array.from({ length: 32 }, () => random() | 0),
  ]
  const expected = []
  exprs.forEach((expr, i) => {
    const name = "test" + i
    source +=
      "#define VIBE_MAIN " +
      (process.platform === "darwin" ? "_" : "") +
      name +
      "\n" +
      emitAssembly(expr) +
      "\n#undef VIBE_MAIN\n"
    c += "extern int32_t " + name + "(int32_t);\n"
    for (const x of inputs) expected.push(evaluate(expr, x))
  })
  assert.match(source, /pushq/)
  c += "int main(void){int32_t xs[]={" + inputs.join(",") + "};\n"
  for (const i of exprs.keys())
    c += "for(int j=0;j<" + inputs.length + ';j++)printf("%d\\n",test' + i + "(xs[j]));\n"
  writeFileSync(join(dir, "all.S"), source)
  writeFileSync(join(dir, "main.c"), c + "return 0;}\n")
  execFileSync(
    "clang",
    [...(process.platform === "darwin" ? ["-arch", "x86_64"] : ["-m64"]), "main.c", "all.S", "-o", "all"],
    { cwd: dir },
  )
  const values = execFileSync(join(dir, "all"), { encoding: "utf8" }).trim().split("\n").map(Number)
  assert.deepEqual(values, expected)
})

test("the native driver accepts int32 endpoints and rejects invalid decimal arguments", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "irforge-driver-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, "kernel.S"), emitAssembly("x"))
  const exe = join(dir, "kernel")
  execFileSync(
    "clang",
    [...(process.platform === "darwin" ? ["-arch", "x86_64"] : ["-m64"]),
      join(import.meta.dirname, "driver.c"), "kernel.S", "-o", exe],
    { cwd: dir },
  )
  const values = ["-2147483648", "0", "2147483647"]
  assert.equal(execFileSync(exe, values, { encoding: "utf8" }), values.join("\n") + "\n")
  for (const arg of ["", "1x", "2147483648", "-2147483649", "99999999999999999999"]) {
    const result = spawnSync(exe, [arg], { encoding: "utf8" })
    assert.equal(result.status, 2, JSON.stringify(arg) + ": " + result.stderr)
    assert.equal(result.stdout, "")
  }
})
