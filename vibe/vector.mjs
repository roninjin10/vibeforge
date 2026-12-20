// SSE2, present on all x86-64 targets. One register per live vector,
// %xmm0 for the original input, %xmm15 for instruction-local scratch.
// Reject unsupported kernels before assembly. The scalar API stays available.
import { simplify, validate } from "./native.mjs"

export function emitBlocks(expr, { unroll = 4, ssse3 = false } = {}) {
  const pool = new Map()
  const body = []
  const ins = (op, src, dst) => body.push("\t" + op + " " + src + ", " + dst)
  const tmp = "%xmm15"
  function gen(node, i) {
    if (i > 14) throw Error("vector register pressure exceeds SSE2 backend limit")
    const dst = "%xmm" + i
    if (node === "x") ins("movdqa", "%xmm0", dst)
    else if (typeof node === "number") {
      if (!pool.has(node)) pool.set(node, "L_vibe_const_" + pool.size)
      ins("movdqa", pool.get(node) + "(%rip)", dst)
    } else {
      const [op, a, b] = node
      gen(a, i)
      if (op === "bswap") {
        // Exchange adjacent bytes, then exchange the two halves of each word.
        ins("movdqa", dst, tmp)
        ins("psllw", "$8", dst)
        ins("psrlw", "$8", tmp)
        ins("por", tmp, dst)
        ins("pshuflw", "$177, " + dst, dst)
        ins("pshufhw", "$177, " + dst, dst)
      } else if (["rol", "shl", "shr", "ushr"].includes(op)) {
        if (typeof b !== "number") throw Error("SSE2 needs constant shift counts")
        if (op === "rol") {
          ins("movdqa", dst, tmp)
          ins("pslld", "$" + b, dst)
          ins("psrld", "$" + (32 - b), tmp)
          ins("por", tmp, dst)
        } else ins({ shl: "pslld", ushr: "psrld", shr: "psrad" }[op], "$" + b, dst)
      } else if (op === "mul" && [3, 5, 9].includes(b)) {
        ins("movdqa", dst, tmp)
        ins("pslld", "$" + Math.log2(b - 1), dst)
        ins("paddd", tmp, dst)
      } else if (op === "mul") {
        // PMULUDQ multiplies even lanes into 64-bit pairs. Repeat for the
        // odd lanes, then interleave the low halves for modular int32 mul.
        const rhs = gen(b, i + 1)
        ins("movdqa", dst, tmp)
        ins("pmuludq", rhs, tmp)
        ins("psrlq", "$32", dst)
        ins("psrlq", "$32", rhs)
        ins("pmuludq", rhs, dst)
        ins("pshufd", "$136, " + tmp, tmp)
        ins("pshufd", "$136, " + dst, dst)
        ins("punpckldq", dst, tmp)
        ins("movdqa", tmp, dst)
      } else {
        const opcodes = { add: "paddd", sub: "psubd", xor: "pxor", and: "pand", or: "por" }
        if (!opcodes[op]) throw Error("unsupported SSE2 operation: " + op)
        const rhs = b === "x" ? "%xmm0" : gen(b, i + 1)
        ins(opcodes[op], rhs, dst)
      }
    }
    return dst
  }
  if (![1, 2, 4, 8, 16].includes(unroll)) throw Error("invalid unroll count")
  const tree = simplify(validate(expr))
  // A byte-aligned rotation following a byte swap is one permutation.
  const rotate = tree[0] === "rol" && typeof tree[2] === "number" && tree[2] % 8 === 0
  const input = rotate ? tree[1] : tree
  const swap = input[0] === "bswap" && input[1] === "x"
  const shuffle = ssse3 && (swap || (rotate && input === "x"))
  const setup = []
  const constants = []
  if (shuffle) {
    const bytes = Array.from({ length: 16 }, (_, i) => {
      const j = (i - (rotate ? tree[2] / 8 : 0)) & 3
      return (i & ~3) + (swap ? 3 - j : j)
    })
    setup.push("\tmovdqa L_vibe_mask(%rip), %xmm15")
    constants.push("L_vibe_mask: .byte " + bytes.join(", "))
    ins("pshufb", tmp, "%xmm0")
  } else gen(tree, 1)
  const block = (i) => {
    const mem = (16 * i) + "(%rdi)"
    return ["\tmovdqu " + mem + ", %xmm0", ...body, "\tmovdqu " + (shuffle ? "%xmm0" : "%xmm1") + ", " + mem]
  }
  // Bound code growth on large agent proposals.
  const main = unroll === 1 || unroll * body.length > 256 ? [] : [
    "\tcmpq $" + unroll + ", %rsi", "\tjb L_vibe_tail", ".p2align 4", "L_vibe_loop:",
    ...Array.from({ length: unroll }, (_, i) => block(i)).flat(),
    "\taddq $" + 16 * unroll + ", %rdi", "\tsubq $" + unroll + ", %rsi",
    "\tcmpq $" + unroll + ", %rsi", "\tjae L_vibe_loop",
  ]
  return [
    "#ifdef __APPLE__",
    "#define VIBE_BLOCKS _vibe_blocks",
    "#else",
    "#define VIBE_BLOCKS vibe_blocks",
    "#endif",
    ".text", ".globl VIBE_BLOCKS", ".p2align 4", "VIBE_BLOCKS:",
    ...setup, ...main, "L_vibe_tail:", "\ttestq %rsi, %rsi", "\tjz L_vibe_done",
    "L_vibe_one:", ...block(0), "\taddq $16, %rdi", "\tdecq %rsi", "\tjnz L_vibe_one",
    "L_vibe_done:", "\tret", ".p2align 4", ...constants,
    ...[...pool].map(([v, label]) => label + ": .long " + [v, v, v, v].join(", ")),
    "",
  ].join("\n")
}
