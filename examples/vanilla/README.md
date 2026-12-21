# Plain TypeScript

The [entry point](src/main.ts) imports a [typed function](src/total.ts) and
[JSON data](src/items.json). No syntax plugins, package manifest or local
TypeScript installation are needed. The example uses a normal
[tsconfig.json](tsconfig.json) with `noEmit` enabled.

## Check the project

From the VibeForge root, use Node 22.19+ and npm.

```sh
npm ci
node vibe/build.mjs examples/vanilla/src/main.ts --check
```

Look for `"checked":true` and `"vibelang":null`. The latter means VibeForge
used its pinned TypeScript 6.0.3 frontend. This command checks the whole
configured project and validates the in-memory emit. It leaves no build
output and does not execute the application. It cannot check whether Bun
can bundle a dependency or the target machine can run the executable.

## Build and run

Use x64 Bun 1.5+ on macOS or Linux. The compiler looks for `bun` on PATH
unless `X64_BUN` is set. On Apple Silicon, follow the next section first.

```sh
node vibe/build.mjs examples/vanilla/src/main.ts --out build/cart \
  --cases examples/vanilla/cases.json
./build/cart
# Total: $42.00
```

The binary is `build/cart`. Its [build report](../../vibe/README.md#optimization-policy-and-caching)
is `build/cart.json`. The [cases file](cases.json) contains `[[]]`, one run
without arguments. The compiler compares the bundled JS with the executable,
including status, stdout and stderr. The public [end-to-end test](../../vibe/integration/vanilla.test.mjs)
also checks the expected output and changes the data to test invalidation.

## Apple Silicon

The target is x86-64. Install Rosetta if needed. Point the compiler at an
x64 Bun executable, even if you usually use native ARM Bun. For a local
install isolated from your project, run these commands from the VibeForge root.

```sh
mkdir -p build/bun-x64
npm pack --silent --ignore-scripts --pack-destination build/bun-x64 @oven/bun-darwin-x64@1.5.0
tar -xzf build/bun-x64/oven-bun-darwin-x64-1.5.0.tgz -C build/bun-x64 package/bin/bun
export X64_BUN="$PWD/build/bun-x64/package/bin/bun"
"$X64_BUN" -e 'console.log(process.arch, Bun.version)'
# x64 1.5.0
```

## Use your own app

Keep the compiler checkout separate. From the app root, after installing
your app’s dependencies, change the path below if necessary.

```sh
VF=../vibeforge/vibe/build.mjs
node "$VF" src/main.ts --check
node "$VF" src/main.ts --project tsconfig.json --out dist/my-app
./dist/my-app
```

- Config discovery starts at the entry file and walks up. `--project`
  accepts a file or a directory containing `tsconfig.json`. Paths on the
  command line are relative to your working directory.
- Use a runnable entry point. The compiler checks all included source
  files, including files outside its import graph. It stages JS in a
  temporary directory under the project and keeps the originals unchanged.
- `noEmit` can stay enabled. Explicit relative `.ts` imports need
  `allowImportingTsExtensions`. VibeForge rewrites supported local `paths`
  aliases in static imports, re-exports and literal dynamic imports.
  Computed module names and runtime file reads can require separate assets.
- Install the types your app uses. For Node APIs, include `@types/node`
  in your app and add `"types": ["node"]` to its compiler options as needed.
  If your app normally uses a different TypeScript version, check the
  diagnostics against your existing type-check command.
- Full apps use Bun’s runtime. Test Node-specific APIs, native packages,
  dynamic imports and filesystem paths on the deployment host. This
  command builds a server or CLI executable. Keep your existing frontend
  bundler for a browser app.
- Ordinary builds use no agent. See [agent search](../../vibe/README.md#agent-loop)
  before enabling it on private code. A project with `vibe.config.json`
  or a `.vibe` entry needs its own modular VibeLang compiler and plugins.

## Verify changes

For a CLI that accepts arguments, supply a JSON array of argument lists.
Use an external suite to assert expected values or exercise a running server.

```sh
printf '%s\n' '[[], ["--help"], ["--name", "Ada Lovelace"]]' > cases.json
node "$VF" src/main.ts --out dist/my-app --cases cases.json
```

Only use cases that should exit successfully. Keep output deterministic.
These checks execute application code multiple times. For a long-running
server use `--test ./verify-server` instead. It receives the executable path
and should start, check and stop the process, exiting nonzero on failure.

For repeated builds of a pinned dependency tree, add `--incremental my-app-v1`.
Change the ID when tools or dependencies change. Ignore the default
`.irforge/` cache in your app or put it elsewhere with `--state DIR`.
