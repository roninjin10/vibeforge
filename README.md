# VibeForge

An experimental compiler for [VibeLang](https://github.com/smithersai/vibelang) and plain TypeScript. An agent can rewrite the optimization passes. VibeForge checks the result and measures compile time and runtime.

## Use it on a vanilla TypeScript project

Clone VibeForge next to your app. Keep your existing `tsconfig.json` and install your app’s dependencies as usual. You don’t need VibeLang, plugins, or an AI account.

```sh
git clone https://github.com/roninjin10/vibeforge.git
cd vibeforge
npm ci
node vibe/build.mjs ../my-app/src/main.ts --check
node vibe/build.mjs ../my-app/src/main.ts --out build/my-app
./build/my-app
```

Replace `../my-app/src/main.ts` with your entry file. The compiler finds the nearest `tsconfig.json`. Use `--project` to select another.

Checking needs Node 22.19+. Building apps needs x64 Bun 1.5+ on macOS or Linux. On Apple Silicon, [set X64_BUN](examples/vanilla/README.md#apple-silicon). Small integer functions can [compile directly to x86-64](vibe/README.md#quick-native-builds-and-bulk-processing).

[Run the example](examples/vanilla/README.md) · [Compiler](vibe/README.md) · [Testing](TESTING.md) · [CPU](bench/compute/README.md) · [Build times](vibe/PERFORMANCE.md) · [HTTP](bench/http/README.md)
