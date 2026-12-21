# VibeForge

An experimental compiler for [VibeLang](https://github.com/smithersai/vibelang) that lets an agent rewrite the optimizer.

The agent can add, remove, or reorder passes. VibeForge checks the result and measures compile time and runtime.

Small integer functions compile directly to x86-64. Full TypeScript apps use Bun.

## Try it

With Node 26.15.1, Clang, and Z3 installed, compile [a function that adds seven](vibe/fixtures/stock/index.ts) and run it with `35`.

```sh
npm ci && npm run demo
# 42
```

[Compiler guide](vibe/README.md) · [CPU](bench/compute/README.md) · [Build times](vibe/PERFORMANCE.md) · [HTTP](bench/http/README.md)
