/**
 * VibeForge VibeLang native backend and proof checker.
 *
 * Expression grammar (JSON):  int32 literal | "x" | ["bswap", expr] | [op, left, right]
 *   op in add sub mul xor and or shl shr ushr rol  (wrapping int32; shift counts masked by 31,
 *   shr is arithmetic, ushr is logical).
 *
 * Exports
 *   emitAssembly(expr)  -> x86-64 SysV AT&T assembly (preprocessed .S) defining
 *                          int32_t vibe_main(int32_t x) as _vibe_main on Apple, vibe_main elsewhere.
 *   evaluate(expr, x)   -> int32 reference oracle.
 *   cost(expr)          -> static cost of the code emitAssembly would produce.
 *   prove(a, b, opts)   -> Promise<{ ok, reason?, counterexample? }> via `z3 -in -smt2`; fails closed.
 */
import { spawn } from 'node:child_process';

export const INT32_MIN = -2147483648;
export const INT32_MAX = 2147483647;
export const MAX_DEPTH = 64;
export const MAX_NODES = 2048;

const OPS = new Set(['add', 'sub', 'mul', 'xor', 'and', 'or', 'shl', 'shr', 'ushr', 'rol']);
const COMMUTATIVE = new Set(['add', 'mul', 'xor', 'and', 'or']);
const SHIFTS = new Set(['shl', 'shr', 'ushr', 'rol']);

export class VibeError extends Error {
  name = 'VibeError';
}

// ---------------------------------------------------------------- validation

function describe(value) {
  try {
    return typeof value === 'bigint' ? `${value}n` : (JSON.stringify(value) ?? typeof value);
  } catch {
    return typeof value;
  }
}

function checkInt32(value, what) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    throw new VibeError(`${what} must be an int32 integer, got ${describe(value)}`);
  }
  return value | 0;
}

/** Validates an expression tree; throws VibeError on malformed input. Returns the tree. */
export function validate(expr) {
  let nodes = 0;
  const walk = (node, depth) => {
    if (depth > MAX_DEPTH) throw new VibeError(`expression depth exceeds ${MAX_DEPTH}`);
    if (++nodes > MAX_NODES) throw new VibeError(`expression size exceeds ${MAX_NODES} nodes`);
    if (typeof node === 'number') {
      checkInt32(node, 'literal');
      return;
    }
    if (typeof node === 'string') {
      if (node !== 'x') throw new VibeError(`unknown variable ${describe(node)}; only "x" is defined`);
      return;
    }
    if (Array.isArray(node) && node.length === 2 && node[0] === 'bswap') {
      walk(node[1], depth + 1);
      return;
    }
    if (!Array.isArray(node) || node.length !== 3) {
      throw new VibeError(`expected int32 literal, "x", or [op, left, right], got ${describe(node)}`);
    }
    if (typeof node[0] !== 'string' || !OPS.has(node[0])) {
      throw new VibeError(`unknown operator ${describe(node[0])}`);
    }
    walk(node[1], depth + 1);
    walk(node[2], depth + 1);
  };
  walk(expr, 1);
  return expr;
}

// ---------------------------------------------------------------- semantics

function applyOp(op, a, b) {
  switch (op) {
    case 'bswap': return (a << 24) | ((a & 0xff00) << 8) | ((a >>> 8) & 0xff00) | (a >>> 24);
    case 'rol': return (a << b) | (a >>> -b);
    case 'add': return (a + b) | 0;
    case 'sub': return (a - b) | 0;
    case 'mul': return Math.imul(a, b);
    case 'xor': return a ^ b;
    case 'and': return a & b;
    case 'or': return a | b;
    case 'shl': return a << (b & 31);
    case 'shr': return a >> (b & 31);
    case 'ushr': return (a >>> (b & 31)) | 0;
    default: throw new VibeError(`unknown operator ${describe(op)}`);
  }
}

function run(node, x) {
  if (typeof node === 'number') return node | 0;
  if (typeof node === 'string') return x;
  return applyOp(node[0], run(node[1], x), node.length === 2 ? 0 : run(node[2], x));
}

/** Reference int32 oracle. */
export function evaluate(expr, x) {
  validate(expr);
  return run(expr, checkInt32(x, 'x'));
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
  return true;
}

// ---------------------------------------------------------------- simplifier (semantics preserving)

const isLit = (n) => typeof n === 'number';
const isLeaf = (n) => !Array.isArray(n);

function log2Pow2(v) {
  if (v === INT32_MIN) return 31;
  return v > 0 && (v & (v - 1)) === 0 ? 31 - Math.clz32(v) : -1;
}

/** Constant folding, identities, strength reduction, and leaf-on-right normalization. */
export function simplify(node) {
  if (isLeaf(node)) return isLit(node) ? node | 0 : node;
  const op = node[0];
  let l = simplify(node[1]);
  if (op === 'bswap') {
    if (isLit(l)) return applyOp(op, l);
    return l[0] === 'bswap' ? l[1] : [op, l];
  }
  let r = simplify(node[2]);
  if (isLit(l) && isLit(r)) return applyOp(op, l, r);
  if (COMMUTATIVE.has(op) && (isLit(l) || (l === 'x' && !isLeaf(r)))) [l, r] = [r, l];
  if (SHIFTS.has(op) && isLit(r)) r &= 31;
  if (isLit(r)) {
    switch (op) {
      case 'add': case 'sub': case 'xor': case 'or': case 'shl': case 'shr': case 'ushr': case 'rol':
        if (r === 0) return l;
        if (op === 'or' && r === -1) return -1;
        break;
      case 'and':
        if (r === 0) return 0;
        if (r === -1) return l;
        break;
      case 'mul': {
        if (r === 0) return 0;
        if (r === 1) return l;
        const k = log2Pow2(r);
        if (k > 0) return ['shl', l, k];
        break;
      }
    }
  }
  if (deepEqual(l, r)) {
    if (op === 'sub' || op === 'xor') return 0;
    if (op === 'and' || op === 'or') return l;
    if (op === 'add') return ['shl', l, 1];
  }
  return [op, l, r];
}

// Search a small instruction vocabulary by its behavior. Samples only
// prune proposals. The caller must prove the winner before using it.
export function propose(expr, { packed = false } = {}) {
  validate(expr);
  let best = simplify(expr);
  let weight = cost(best);
  if (weight <= 1) return best;
  const probes = [0, 1, -1, 0x12345678, 0x57639fba, INT32_MIN, INT32_MAX];
  const outputs = probes.map(x => run(best, x));
  function consider(candidate) {
    if (probes.some((x, i) => run(candidate, x) !== outputs[i])) return;
    const next = cost(candidate);
    if (next < weight) {
      const replacement = simplify(candidate);
      // A lone rotate lost to the short shift/or sequence on Rosetta.
      // Keep it available for packed kernels and larger reductions.
      if (!packed && weight <= 5 && replacement[0] === 'rol' && replacement[1] === 'x') return;
      best = replacement;
      weight = next;
    }
  }
  const base = outputs[0];
  consider(['add', ['mul', 'x', (outputs[1] - base) | 0], base]);
  // Each output bit is either constant, the matching input bit or its inverse.
  consider(['xor', ['and', 'x', outputs[2] ^ base], base]);
  if (weight > 2) {
    for (const input of ['x', ['bswap', 'x']]) {
      for (let n = 0; n < 32; n++) {
        const rotation = ['rol', input, n];
        consider(['xor', rotation, base]);
        consider(['add', rotation, base]);
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- x86-64 code generation
//
// Register discipline (SysV, leaf function, no frame):
//   %edi  holds x for the whole function and is never written.
//   %eax  result; %edx %esi %r8d-%r11d scratch; %ecx reserved for shift counts / spill reloads.
//   Callee-saved registers (rbx rbp r12-r15) are never touched. Spills use pushq/popq, always balanced.

const X_REG = '%edi';
const COUNT_REG = '%ecx';
const RESULT_REG = '%eax';
const SCRATCH = ['%edx', '%esi', '%r8d', '%r9d', '%r10d', '%r11d'];
const REG64 = {
  '%eax': '%rax', '%ecx': '%rcx', '%edx': '%rdx', '%esi': '%rsi', '%edi': '%rdi',
  '%r8d': '%r8', '%r9d': '%r9', '%r10d': '%r10', '%r11d': '%r11',
};
const SHIFT_MNEMONIC = { shl: 'shll', shr: 'sarl', ushr: 'shrl', rol: 'roll' };
const ALU_MNEMONIC = { add: 'addl', sub: 'subl', mul: 'imull', xor: 'xorl', and: 'andl', or: 'orl' };
const COST = { simple: 1, imul: 3, spill: 2 };

const ins = (out, text, weight = COST.simple) => out.push({ text, weight });

/** Sethi-Ullman register need for computing `node` into one register. */
function need(node) {
  if (isLeaf(node)) return 1;
  const [op, l, r] = node;
  if (isLeaf(r)) return need(l);
  if (isLeaf(l) && (isLit(l) || SHIFTS.has(op))) return need(r);
  const nl = need(l);
  const nr = need(r);
  return nl === nr ? nl + 1 : Math.max(nl, nr);
}

function loadLeaf(leaf, dst, out) {
  if (leaf === 'x') ins(out, `movl ${X_REG}, ${dst}`);
  else if (leaf === 0) ins(out, `xorl ${dst}, ${dst}`);
  else ins(out, `movl $${leaf}, ${dst}`);
}

function emitImm(op, imm, dst, out) {
  switch (op) {
    case 'add': if (imm !== 0) ins(out, `addl $${imm}, ${dst}`); return;
    case 'sub': if (imm !== 0) ins(out, `subl $${imm}, ${dst}`); return;
    case 'xor':
      if (imm === -1) ins(out, `notl ${dst}`);
      else if (imm !== 0) ins(out, `xorl $${imm}, ${dst}`);
      return;
    case 'and':
      if (imm === 0) ins(out, `xorl ${dst}, ${dst}`);
      else if (imm !== -1) ins(out, `andl $${imm}, ${dst}`);
      return;
    case 'or':
      if (imm === -1) ins(out, `movl $-1, ${dst}`);
      else if (imm !== 0) ins(out, `orl $${imm}, ${dst}`);
      return;
    case 'mul': {
      if (imm === 0) { ins(out, `xorl ${dst}, ${dst}`); return; }
      if (imm === 1) return;
      if (imm === -1) { ins(out, `negl ${dst}`); return; }
      const k = log2Pow2(imm);
      if (k > 0) { ins(out, `shll $${k}, ${dst}`); return; }
      if (imm === 3 || imm === 5 || imm === 9) {
        ins(out, `leal (${REG64[dst]},${REG64[dst]},${imm - 1}), ${dst}`);
        return;
      }
      ins(out, `imull $${imm}, ${dst}, ${dst}`, COST.imul);
      return;
    }
    default: {
      const c = imm & 31;
      if (c !== 0) ins(out, `${SHIFT_MNEMONIC[op]} $${c}, ${dst}`);
    }
  }
}

function emitReg(op, src, dst, out) {
  if (SHIFTS.has(op)) {
    if (src !== COUNT_REG) ins(out, `movl ${src}, ${COUNT_REG}`);
    ins(out, `${SHIFT_MNEMONIC[op]} %cl, ${dst}`);
    return;
  }
  ins(out, `${ALU_MNEMONIC[op]} ${src}, ${dst}`, op === 'mul' ? COST.imul : COST.simple);
}

/** Computes `node` into `dst`; `free` lists scratch registers not live at this point. */
function gen(node, dst, free, out) {
  if (isLeaf(node)) { loadLeaf(node, dst, out); return; }
  const [op, l, r] = node;
  if (op === 'bswap') {
    gen(l, dst, free, out);
    ins(out, `bswapl ${dst}`);
    return;
  }
  if (isLit(r) && (op === 'add' || op === 'sub')) {
    const offset = op === 'add' ? r : (-r | 0);
    if (l === 'x') {
      ins(out, `leal ${offset}(%rdi), ${dst}`);
      return;
    }
    if (l[0] === 'mul' && l[1] === 'x' && [3, 5, 9].includes(l[2])) {
      ins(out, `leal ${offset}(%rdi,%rdi,${l[2] - 1}), ${dst}`);
      return;
    }
  }
  if (isLeaf(r)) {
    gen(l, dst, free, out);
    if (isLit(r)) emitImm(op, r, dst, out);
    else emitReg(op, X_REG, dst, out);
    return;
  }
  if (isLeaf(l) && (isLit(l) || SHIFTS.has(op) || free.length === 0)) {
    gen(r, dst, free, out);
    if (op === 'sub' && isLit(l)) {
      ins(out, `negl ${dst}`);
      emitImm('add', l, dst, out);
      return;
    }
    ins(out, `movl ${dst}, ${COUNT_REG}`);
    loadLeaf(l, dst, out);
    emitReg(op, COUNT_REG, dst, out);
    return;
  }
  if (free.length === 0) {
    gen(r, dst, [], out);
    ins(out, `pushq ${REG64[dst]}`, COST.spill);
    gen(l, dst, [], out);
    ins(out, `popq ${REG64[COUNT_REG]}`, COST.spill);
    emitReg(op, COUNT_REG, dst, out);
    return;
  }
  const [tmp, ...rest] = free;
  if (need(r) > need(l)) {
    gen(r, tmp, [dst, ...rest], out);
    gen(l, dst, rest, out);
  } else {
    gen(l, dst, free, out);
    gen(r, tmp, rest, out);
  }
  emitReg(op, tmp, dst, out);
}

function emitBody(expr) {
  const out = [];
  gen(simplify(validate(expr)), RESULT_REG, SCRATCH, out);
  return out;
}

/** Static code cost (weighted instruction count) of the code emitAssembly produces. */
export function cost(expr) {
  return emitBody(expr).reduce((sum, i) => sum + i.weight, 0);
}

/** x86-64 SysV assembly text for int32_t vibe_main(int32_t x), to be assembled as a preprocessed .S. */
export function emitAssembly(expr) {
  const body = emitBody(expr);
  const lines = [
    '/* VibeForge VibeLang native backend: int32_t vibe_main(int32_t x), x86-64 SysV leaf function. */',
    `/* expr: ${JSON.stringify(simplify(expr))} */`,
    '#ifndef VIBE_MAIN',
    '#ifdef __APPLE__',
    '#define VIBE_MAIN _vibe_main',
    '#else',
    '#define VIBE_MAIN vibe_main',
    '#endif',
    '#endif',
    '\t.text',
    '#ifndef __APPLE__',
    '\t.type VIBE_MAIN, @function',
    '#endif',
    '\t.globl VIBE_MAIN',
    '\t.p2align 4',
    'VIBE_MAIN:',
    ...body.map((i) => `\t${i.text}`),
    '\tret',
    '#ifndef __APPLE__',
    '\t.size VIBE_MAIN, .-VIBE_MAIN',
    '\t.section .note.GNU-stack,"",@progbits',
    '#endif',
    '',
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------- SMT encoding and z3 proof

/** SMT-LIB QF_BV term for an expression over the 32-bit constant `x`. */
export function toSmt(node) {
  if (isLit(node)) return `(_ bv${node >>> 0} 32)`;
  if (node === 'x') return 'x';
  const [op, l, r] = node;
  const a = toSmt(l);
  if (op === 'bswap') {
    // Bind once so deeply nested permutations have linear SMT size.
    return `(let ((v ${a})) (concat (concat ((_ extract 7 0) v) ((_ extract 15 8) v)) (concat ((_ extract 23 16) v) ((_ extract 31 24) v))))`;
  }
  const b = toSmt(r);
  if (op === 'rol') {
    return `(let ((v ${a}) (c ${b})) (bvor (bvshl v (bvand c #x0000001f)) (bvlshr v (bvand (bvneg c) #x0000001f))))`;
  }
  switch (op) {
    case 'add': return `(bvadd ${a} ${b})`;
    case 'sub': return `(bvsub ${a} ${b})`;
    case 'mul': return `(bvmul ${a} ${b})`;
    case 'xor': return `(bvxor ${a} ${b})`;
    case 'and': return `(bvand ${a} ${b})`;
    case 'or': return `(bvor ${a} ${b})`;
    case 'shl': return `(bvshl ${a} (bvand ${b} #x0000001f))`;
    case 'shr': return `(bvashr ${a} (bvand ${b} #x0000001f))`;
    case 'ushr': return `(bvlshr ${a} (bvand ${b} #x0000001f))`;
    default: throw new VibeError(`unknown operator ${describe(op)}`);
  }
}

function proofScript(original, candidate) {
  return [
    '(set-option :produce-models true)',
    '(set-logic QF_BV)',
    '(declare-const x (_ BitVec 32))',
    `(assert (distinct ${toSmt(original)} ${toSmt(candidate)}))`,
    '(check-sat)',
    '',
  ].join('\n');
}

function sampleInputs() {
  const xs = [
    0, 1, -1, 2, -2, 3, -3, 7, -7, 31, 32, 33, -31, -32, -33, 255, 256, 65535, 65536,
    INT32_MIN, INT32_MIN + 1, INT32_MAX, INT32_MAX - 1,
    0x55555555, 0xaaaaaaaa | 0, 0x0f0f0f0f, 0xf0f0f0f0 | 0, 0x00ff00ff, 0xff00ff00 | 0,
  ];
  let seed = 0x9e3779b9 | 0;
  for (let i = 0; i < 64; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    xs.push(seed);
  }
  return xs;
}

function runZ3(script, z3Path, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    let timer;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(result);
    };
    let child;
    try {
      const seconds = Math.max(1, Math.ceil(timeoutMs / 1000));
      child = spawn(z3Path, ['-in', '-smt2', `-T:${seconds}`], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      finish({ error: `could not be started: ${e.message}` });
      return;
    }
    let out = '';
    let err = '';
    timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
        child.stdout.destroy();
        child.stderr.destroy();
      } catch { /* already gone */ }
      finish({ error: `timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    child.on('error', (e) => finish({ error: `could not be started: ${e.message}` }));
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code, signal) => finish({ out, err, code, signal }));
    child.stdin.on('error', () => { /* z3 exited early; reported via close/error */ });
    child.stdin.end(script);
  });
}

function parseModel(out) {
  const m = /\(define-fun\s+x\s+\(\)\s+\(_\s+BitVec\s+32\)\s+(#x[0-9a-fA-F]{1,8}|#b[01]{1,32})\s*\)/.exec(out);
  if (!m) return undefined;
  const tok = m[1];
  return tok.startsWith('#x') ? parseInt(tok.slice(2), 16) | 0 : parseInt(tok.slice(2), 2) | 0;
}

const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });

function counterexample(x, a, b) {
  return fail(`counterexample x=${x}: original=${a}, candidate=${b}`, { counterexample: x });
}

/**
 * Proves original ≡ candidate for all int32 x, or fails closed.
 * options: { timeoutMs = 10000, z3Path = $VIBE_Z3 ?? 'z3' }
 */
export async function prove(original, candidate, options = {}) {
  const { timeoutMs = 10000, z3Path = process.env.VIBE_Z3 ?? 'z3' } = options;
  try { validate(original); } catch (e) { return fail(`invalid original: ${e.message}`); }
  try { validate(candidate); } catch (e) { return fail(`invalid candidate: ${e.message}`); }
  if (deepEqual(original, candidate)) return { ok: true };

  for (const x of sampleInputs()) {
    const a = run(original, x);
    const b = run(candidate, x);
    if (a !== b) return counterexample(x, a, b);
  }

  const res = await runZ3(proofScript(original, candidate), z3Path, timeoutMs);
  if (res.error) return fail(`z3 ${res.error}; equivalence unproven`);
  const verdict = res.out.trim().split('\n')[0]?.trim() ?? '';
  if (res.code !== 0 || res.signal || res.err.trim() || res.out.trim() !== verdict)
    return fail('z3 did not finish cleanly; equivalence unproven');
  if (verdict === 'unsat') return { ok: true };
  if (verdict === 'sat') {
    const model = await runZ3(proofScript(original, candidate) + '(get-model)\n', z3Path, timeoutMs);
    if (model.error || model.code !== 0) return fail('z3 reported sat without a usable model');
    const x = parseModel(model.out);
    if (x === undefined) return fail('z3 found a counterexample but its model could not be parsed');
    const a = run(original, x);
    const b = run(candidate, x);
    if (a === b) return fail(`z3 reported x=${x} as a counterexample but the oracle agrees; encoding mismatch`, { counterexample: x });
    return counterexample(x, a, b);
  }
  const detail = verdict || res.err.trim().split('\n')[0] || 'no output';
  return fail(`z3 returned "${detail}" (exit ${res.code ?? res.signal}); equivalence unproven`);
}
