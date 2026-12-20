import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  INT32_MAX, INT32_MIN, MAX_DEPTH, MAX_NODES, VibeError,
  cost, emitAssembly, evaluate, prove, simplify, validate,
} from './native.mjs';

const hasTool = (cmd, args) => {
  try {
    return spawnSync(cmd, args, { stdio: 'ignore', timeout: 20000 }).status === 0;
  } catch {
    return false;
  }
};
const hasZ3 = hasTool('z3', ['-version']);
const hasClang = hasTool('clang', ['--version']);
const isDarwin = process.platform === 'darwin';

const SAMPLE_XS = [0, 1, -1, 7, -7, 31, 32, 33, 255, -256, 123456789, -123456789, 0x7fffffff, INT32_MIN, INT32_MIN + 1];

/** Instruction lines (trimmed) of the emitted function body, including the final ret. */
const body = (expr) =>
  emitAssembly(expr)
    .split('\n')
    .filter((l) => l.startsWith('\t') && !l.startsWith('\t.'))
    .map((l) => l.trim());

/** Balanced tree of depth d with distinct non-foldable leaves (register need d + 1). */
function busyTree(depth, counter = { n: 1 }) {
  if (depth === 0) return ['xor', 'x', counter.n++];
  const ops = ['add', 'sub', 'mul', 'xor', 'or', 'and'];
  const op = ops[counter.n % ops.length];
  return [op, busyTree(depth - 1, counter), busyTree(depth - 1, counter)];
}

const CODEGEN_CASES = [
  42,
  0,
  'x',
  ['add', 'x', 1],
  ['sub', 10, 'x'],
  ['sub', 0, ['add', 'x', 1]],
  ['mul', ['add', 'x', 3], ['sub', 'x', 7]],
  ['shr', ['mul', 'x', -5], ['add', 'x', 1]],
  ['ushr', 'x', 33],
  ['shr', 'x', -1],
  ['shl', 3, ['and', 'x', 7]],
  ['shl', 'x', ['and', 'x', 7]],
  ['sub', 'x', ['mul', 'x', 'x']],
  ['xor', ['or', ['and', 'x', 255], ['shl', 'x', 8]], ['ushr', 'x', 24]],
  ['add', ['mul', 'x', 3], ['mul', 'x', 9]],
  ['mul', 'x', INT32_MIN],
  ['mul', 'x', 7],
  ['xor', 'x', -1],
  ['or', ['and', 'x', 0], ['mul', 'x', 1]],
  busyTree(3),
  busyTree(8),
];

describe('evaluate', () => {
  test('literals and x', () => {
    assert.equal(evaluate(5, 123), 5);
    assert.equal(evaluate(-0, 1), 0);
    assert.equal(evaluate('x', -7), -7);
    assert.equal(evaluate(INT32_MIN, 0), INT32_MIN);
  });

  test('wrapping arithmetic', () => {
    assert.equal(evaluate(['add', INT32_MAX, 1], 0), INT32_MIN);
    assert.equal(evaluate(['sub', INT32_MIN, 1], 0), INT32_MAX);
    assert.equal(evaluate(['mul', 65536, 65536], 0), 0);
    assert.equal(evaluate(['mul', 'x', -1], INT32_MIN), INT32_MIN);
    assert.equal(evaluate(['mul', 'x', 'x'], 123456789), Math.imul(123456789, 123456789));
    assert.equal(evaluate(['sub', 10, 'x'], 13), -3);
  });

  test('bitwise ops', () => {
    assert.equal(evaluate(['xor', 'x', -1], 5), -6);
    assert.equal(evaluate(['and', 'x', 255], -1), 255);
    assert.equal(evaluate(['or', 'x', INT32_MIN], 1), INT32_MIN + 1);
  });

  test('shifts mask count by 31, shr arithmetic, ushr logical', () => {
    assert.equal(evaluate(['shl', 'x', 33], 1), 2);
    assert.equal(evaluate(['shl', 'x', 32], 5), 5);
    assert.equal(evaluate(['shl', 'x', 31], 1), INT32_MIN);
    assert.equal(evaluate(['shl', 1, 'x'], 32), 1);
    assert.equal(evaluate(['shr', 'x', 1], -8), -4);
    assert.equal(evaluate(['shr', 'x', -1], -1), -1);
    assert.equal(evaluate(['shr', 'x', 31], INT32_MIN), -1);
    assert.equal(evaluate(['ushr', 'x', 1], -8), 0x7ffffffc);
    assert.equal(evaluate(['ushr', 'x', 31], -1), 1);
    assert.equal(evaluate(['ushr', 'x', 0], -1), -1);
  });

  test('rejects non-int32 x', () => {
    assert.throws(() => evaluate('x', 1.5), VibeError);
    assert.throws(() => evaluate('x', '3'), VibeError);
    assert.throws(() => evaluate('x', 2 ** 31), VibeError);
  });
});

describe('validation', () => {
  const invalid = [
    'y', '', 1.5, NaN, Infinity, 2 ** 31, -(2 ** 31) - 1, 1n, null, undefined, true, {}, [],
    ['add'], ['add', 'x'], ['add', 'x', 1, 2], ['div', 'x', 1], ['ADD', 'x', 1], ['add', 'x', '1'],
    ['add', 'x', [1]], [['add'], 'x', 1], ['add', 'x', {}], [null, 'x', 1], ['shl', 'x', 1.0001],
  ];

  test('malformed expressions are rejected everywhere', () => {
    for (const expr of invalid) {
      assert.throws(() => validate(expr), VibeError, `validate ${String(expr)}`);
      assert.throws(() => evaluate(expr, 0), VibeError, `evaluate ${String(expr)}`);
      assert.throws(() => cost(expr), VibeError, `cost ${String(expr)}`);
      assert.throws(() => emitAssembly(expr), VibeError, `emitAssembly ${String(expr)}`);
    }
  });

  test('depth limit', () => {
    let ok = 'x';
    for (let i = 0; i < MAX_DEPTH - 1; i++) ok = ['add', ok, 1];
    assert.equal(validate(ok), ok);
    assert.throws(() => validate(['add', ok, 1]), /depth/);
  });

  test('size limit', () => {
    const full = (d) => (d === 0 ? 'x' : ['add', full(d - 1), full(d - 1)]);
    const fits = full(9);
    assert.equal(validate(fits), fits);
    assert.ok(2 ** 12 - 1 > MAX_NODES);
    assert.throws(() => validate(full(11)), /size/);
  });

  test('prove fails closed on invalid input', async () => {
    const a = await prove(['div', 'x', 1], 'x');
    assert.equal(a.ok, false);
    assert.match(a.reason, /invalid original/);
    const b = await prove('x', ['add', 'x']);
    assert.equal(b.ok, false);
    assert.match(b.reason, /invalid candidate/);
  });
});

describe('simplify', () => {
  test('preserves semantics on sample inputs', () => {
    for (const expr of CODEGEN_CASES) {
      const s = simplify(expr);
      for (const x of SAMPLE_XS) assert.equal(evaluate(s, x), evaluate(expr, x), JSON.stringify(expr));
    }
  });

  test('folds and reduces', () => {
    assert.equal(simplify(['add', 2, 3]), 5);
    assert.equal(simplify(['add', 'x', 0]), 'x');
    assert.deepEqual(simplify(['mul', 'x', 8]), ['shl', 'x', 3]);
    assert.deepEqual(simplify(['mul', 'x', INT32_MIN]), ['shl', 'x', 31]);
    assert.deepEqual(simplify(['add', 5, 'x']), ['add', 'x', 5]);
    assert.equal(simplify(['xor', ['add', 'x', 1], ['add', 'x', 1]]), 0);
    assert.deepEqual(simplify(['shl', 'x', 33]), ['shl', 'x', 1]);
  });
});

describe('emitAssembly', () => {
  test('defines vibe_main with Apple/ELF symbol handling via cpp', () => {
    const asm = emitAssembly(['add', 'x', 1]);
    for (const needle of [
      '#ifdef __APPLE__', '#define VIBE_MAIN _vibe_main', '#define VIBE_MAIN vibe_main',
      '.globl VIBE_MAIN', 'VIBE_MAIN:', '\tret\n', '.note.GNU-stack',
    ]) assert.ok(asm.includes(needle), `missing ${needle}`);
    assert.ok(!/^#(?!(ifdef|ifndef|define|else|endif)\b)/m.test(asm), 'only cpp directives may start with #');
    assert.equal(emitAssembly(['add', 'x', 1]), asm, 'deterministic');
  });

  test('ABI discipline: no callee-saved registers, x in %edi never written, balanced spills', () => {
    for (const expr of CODEGEN_CASES) {
      const lines = body(expr);
      assert.equal(lines.at(-1), 'ret');
      for (const l of lines) {
        assert.ok(!/%(r(bx|bp|sp|1[2-5][dwb]?)|ebx|ebp|esp)\b/.test(l), `callee-saved/stack register in "${l}"`);
        assert.ok(!/%[er]di\s*$/.test(l), `x register written in "${l}"`);
        assert.ok(!/\bcall|\bjmp|\bj[a-z]+\s/.test(l), `control flow in "${l}"`);
      }
      const pushes = lines.filter((l) => l.startsWith('pushq')).length;
      const pops = lines.filter((l) => l.startsWith('popq')).length;
      assert.equal(pushes, pops, `unbalanced stack for ${JSON.stringify(expr)}`);
    }
  });

  test('peepholes use immediates, lea and shifts', () => {
    assert.deepEqual(body(0), ['xorl %eax, %eax', 'ret']);
    assert.deepEqual(body(['add', 'x', 0]), ['movl %edi, %eax', 'ret']);
    assert.deepEqual(body(['add', 'x', 1]), ['movl %edi, %eax', 'addl $1, %eax', 'ret']);
    assert.ok(body(['mul', 'x', 8]).includes('shll $3, %eax'));
    assert.ok(body(['mul', 'x', 3]).includes('leal (%rax,%rax,2), %eax'));
    assert.ok(body(['mul', 'x', 7]).includes('imull $7, %eax, %eax'));
    assert.ok(body(['ushr', 'x', 33]).includes('shrl $1, %eax'));
    assert.ok(body(['shr', 'x', -1]).includes('sarl $31, %eax'));
    assert.ok(body(['xor', 'x', -1]).includes('notl %eax'));
    assert.ok(body(['sub', 0, ['add', 'x', 1]]).includes('negl %eax'));
    assert.ok(body(['shl', 'x', ['and', 'x', 7]]).includes('shll %cl, %eax'));
    assert.ok(body(['sub', 'x', ['mul', 'x', 'x']]).includes('subl %edx, %eax'));
  });

  test('spills only under high register pressure', () => {
    assert.ok(!body(busyTree(3)).some((l) => l.startsWith('pushq')));
    const deep = body(busyTree(8));
    assert.ok(deep.some((l) => l.startsWith('pushq')));
    assert.ok(deep.some((l) => l === 'popq %rcx'));
  });

  test(
    'assembles with clang and matches the oracle',
    { skip: !hasClang && 'clang not found' },
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'vibe-native-'));
      try {
        const archFlags = process.arch === 'x64' ? [] : isDarwin ? ['-arch', 'x86_64'] : ['--target=x86_64-linux-gnu'];
        const objects = [];
        CODEGEN_CASES.forEach((expr, i) => {
          const src = join(dir, `f${i}.S`);
          const obj = join(dir, `f${i}.o`);
          writeFileSync(src, emitAssembly(expr));
          const r = spawnSync('clang', [...archFlags, '-c', `-DVIBE_MAIN=${isDarwin ? '_' : ''}f${i}`, '-o', obj, src], { encoding: 'utf8', timeout: 60000 });
          assert.equal(r.status, 0, `assembling ${JSON.stringify(expr)} failed:\n${r.stderr}\n${emitAssembly(expr)}`);
          objects.push(obj);
        });

        const canLink = process.arch === 'x64' || isDarwin;
        if (!canLink) return;
        const harness = join(dir, 'harness.c');
        writeFileSync(harness, [
          '#include <stdint.h>',
          '#include <stdio.h>',
          '#include <stdlib.h>',
          ...CODEGEN_CASES.map((_, i) => `int32_t f${i}(int32_t);`),
          'typedef int32_t (*fn)(int32_t);',
          `static fn fns[] = { ${CODEGEN_CASES.map((_, i) => `f${i}`).join(', ')} };`,
          'int main(int argc, char **argv) {',
          '  for (unsigned i = 0; i < sizeof fns / sizeof fns[0]; i++)',
          '    for (int a = 1; a < argc; a++)',
          '      printf("%u %s %d\\n", i, argv[a], (int)fns[i]((int32_t)strtol(argv[a], NULL, 10)));',
          '  return 0;',
          '}',
          '',
        ].join('\n'));
        const bin = join(dir, 'vibe-test');
        const link = spawnSync('clang', [...archFlags, '-o', bin, harness, ...objects], { encoding: 'utf8', timeout: 120000 });
        assert.equal(link.status, 0, `link failed:\n${link.stderr}`);

        const canRun = process.arch === 'x64' || (isDarwin && hasTool('arch', ['-x86_64', '/usr/bin/true']));
        if (!canRun) return;
        const run = spawnSync(bin, SAMPLE_XS.map(String), { encoding: 'utf8', timeout: 60000 });
        assert.equal(run.status, 0, `run failed: ${run.stderr}`);
        const lines = run.stdout.trim().split('\n');
        assert.equal(lines.length, CODEGEN_CASES.length * SAMPLE_XS.length);
        for (const line of lines) {
          const [i, x, got] = line.split(' ').map(Number);
          assert.equal(got, evaluate(CODEGEN_CASES[i], x), `${JSON.stringify(CODEGEN_CASES[i])} at x=${x}`);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('cost', () => {
  test('is a positive number that tracks code quality', () => {
    assert.ok(Number.isFinite(cost(42)) && cost(42) > 0);
    assert.equal(cost(['add', 'x', 0]), cost('x'));
    assert.ok(cost(['shl', 'x', 3]) < cost(['mul', 'x', 7]));
    assert.ok(cost(['mul', 'x', 8]) < cost(['mul', 'x', 7]));
    assert.ok(cost(['add', 'x', 1]) < cost(['add', ['mul', 'x', 'x'], 1]));
    assert.ok(cost(busyTree(8)) > cost(busyTree(3)));
  });
});

describe('prove', () => {
  const z3 = { skip: !hasZ3 && 'z3 not found' };

  test('identical trees are trivially equivalent', async () => {
    assert.deepEqual(await prove(['add', 'x', 1], ['add', 'x', 1]), { ok: true });
  });

  test('accepts true equivalences', z3, async () => {
    const pairs = [
      [['mul', 'x', 8], ['shl', 'x', 3]],
      [['add', 'x', 'x'], ['mul', 'x', 2]],
      [['sub', 0, ['sub', 0, 'x']], 'x'],
      [['xor', ['xor', 'x', 5], 5], 'x'],
      [['and', ['or', 'x', 255], 255], 255],
      [['mul', ['mul', 'x', 3], 5], ['mul', 'x', 15]],
      [['shl', 'x', 32], 'x'],
      [['shr', ['shl', 'x', 24], 24], ['sub', ['xor', ['and', 'x', 255], 128], 128]],
      [['ushr', 'x', 31], ['and', ['shr', 'x', 31], 1]],
      [['sub', 'x', ['and', 'x', 'x']], 0],
    ];
    for (const [a, b] of pairs) {
      const r = await prove(a, b);
      assert.deepEqual(r, { ok: true }, `${JSON.stringify(a)} vs ${JSON.stringify(b)}: ${r.reason}`);
    }
  });

  test('rejects wrong proposals with a verified counterexample', z3, async () => {
    const pairs = [
      [['shr', 'x', 1], ['ushr', 'x', 1]],
      [['mul', 'x', 3], ['add', 'x', 2]],
      [['shl', 'x', 32], 0],
      [['add', 'x', 1], ['sub', 'x', -2]],
      [['and', 'x', 255], ['and', 'x', 127]],
      [7, 8],
    ];
    for (const [a, b] of pairs) {
      const r = await prove(a, b);
      assert.equal(r.ok, false, `${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
      assert.match(r.reason, /counterexample/);
      assert.equal(typeof r.counterexample, 'number');
      assert.notEqual(evaluate(a, r.counterexample), evaluate(b, r.counterexample));
    }
  });

  test('finds a needle counterexample that random testing misses', z3, async () => {
    const c = 305419896;
    const d = ['xor', 'x', c];
    let acc = d;
    for (const s of [5, 10, 15, 20, 25, 30]) acc = ['or', acc, ['ushr', d, s]];
    const original = ['ushr', 1, acc]; // 1 iff x == c, else 0
    const r = await prove(original, 0);
    assert.equal(r.ok, false);
    assert.equal(r.counterexample, c);
    assert.match(r.reason, new RegExp(`x=${c}`));
  });

  test('fails closed when z3 is unavailable', async () => {
    const r = await prove(['mul', 'x', 8], ['shl', 'x', 3], { z3Path: join(tmpdir(), 'no-such-z3-binary') });
    assert.equal(r.ok, false);
    assert.match(r.reason, /z3 .*unproven/);
  });

  test('fails closed on timeout', { skip: process.platform === 'win32' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vibe-z3-'));
    try {
      const fake = join(dir, 'slow-z3');
      writeFileSync(fake, '#!/bin/sh\nexec sleep 30\n');
      chmodSync(fake, 0o755);
      const r = await prove(['mul', 'x', 8], ['shl', 'x', 3], { z3Path: fake, timeoutMs: 300 });
      assert.equal(r.ok, false);
      assert.match(r.reason, /timed out/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('fails closed on garbage solver output', { skip: process.platform === 'win32' }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vibe-z3-'));
    try {
      const fake = join(dir, 'bad-z3');
      writeFileSync(fake, '#!/bin/sh\ncat >/dev/null\necho unknown\n');
      chmodSync(fake, 0o755);
      const r = await prove(['mul', 'x', 8], ['shl', 'x', 3], { z3Path: fake });
      assert.equal(r.ok, false);
      assert.match(r.reason, /unknown/);
      writeFileSync(fake, '#!/bin/sh\ncat >/dev/null\necho unsat\nexit 1\n');
      const crash = await prove(['mul', 'x', 8], ['shl', 'x', 3], { z3Path: fake });
      assert.equal(crash.ok, false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
