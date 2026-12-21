import { createRequire } from "node:module"
import { dirname, join, relative, resolve } from "node:path"
import { existsSync, statSync } from "node:fs"
import { pathToFileURL } from "node:url"

// An explicit project wins. Otherwise start at the entry, even when the
// compiler was invoked from a different checkout.
export function findProject(entry, project) {
  if (!existsSync(entry) || !statSync(entry).isFile()) throw Error("entry file not found: " + entry)
  if (project !== undefined) {
    const path = resolve(project)
    const config = existsSync(path) && statSync(path).isDirectory() ? join(path, "tsconfig.json") : path
    if (!existsSync(config) || !statSync(config).isFile()) throw Error("project file not found: " + config)
    return config
  }
  for (let dir = dirname(entry); ; dir = dirname(dir)) {
    const config = join(dir, "tsconfig.json")
    if (existsSync(config)) return config
    if (dir === dirname(dir)) throw Error("no tsconfig.json above " + entry + ", specify --project FILE")
  }
}

function compilerPackage(config) {
  try {
    return createRequire(config).resolve("vibelang/package.json")
  } catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error
    return null
  }
}

export function typescriptFor(config, pkg = compilerPackage(config)) {
  return createRequire(pkg ?? import.meta.url)("typescript")
}

// Both frontends use the same program, emit, diagnostics and backend pipeline.
// Plain TS has no virtual files, syntax transforms or diagnostic remapping.
const identity = value => value
export async function frontendFor(entry, config) {
  const pkg = compilerPackage(config)
  if (pkg) {
    const core = join(dirname(pkg), "core")
    const files = ["index.mjs", "project.mjs"].map(name => join(core, name))
    if (!files.every(file => existsSync(file)))
      throw Error("incompatible vibelang package: expected the modular compiler in " + core)
    const { loadPlugins } = await import(pathToFileURL(files[0]))
    const { languageConfig, createProject, configureCompilerHost, toVirtual } = await import(pathToFileURL(files[1]))
    return { pkg, ts: typescriptFor(config, pkg), inputs: [pkg, ...files, import.meta.filename],
      loadPlugins, languageConfig, createProject, configureCompilerHost, toVirtual }
  }
  if (entry.endsWith(".vibe") || existsSync(join(dirname(config), "vibe.config.json")))
    throw Error("this project needs the modular vibelang compiler and its configured plugins")
  const ts = typescriptFor(config, null)
  return {
    pkg, ts, inputs: [import.meta.filename, createRequire(import.meta.url).resolve("typescript/package.json")],
    toVirtual: identity,
    languageConfig: () => undefined,
    createProject: (_, host = ts.sys) => ({
      host, physical: identity, remap: identity, pluginDiagnostics: () => [],
    }),
    configureCompilerHost(options, host) {
      const base = ts.createCompilerHost(options)
      return {
        ...base,
        fileExists: host.fileExists, readFile: host.readFile, readDirectory: host.readDirectory,
        realpath: host.realpath,
        getSourceFile(path, language) {
          const text = host.readFile(path)
          return text === undefined ? undefined : ts.createSourceFile(path, text, language)
        },
      }
    },
  }
}

// TypeScript checks "paths" imports but normally leaves the bare names in
// emitted JS. Bind aliases to the checked local source before CJS/ESM emit
// so the bundler cannot follow them back out to untransformed project files.
export function aliasTransformer(ts, program, options) {
  if (!options.paths) return undefined
  const checker = program.getTypeChecker()
  const jsName = path => path.replace(/\.(m|c)?tsx?$/, (_, kind) =>
    path.endsWith(".tsx") && options.jsx === ts.JsxEmit.Preserve ? ".jsx" : "." + (kind ?? "") + "js")
  return {
    before: [context => source => {
      function visit(node) {
        if (ts.isStringLiteralLike(node) && !node.text.startsWith(".")) {
          const owner = node.parent
          const specifier = ((ts.isImportDeclaration(owner) || ts.isExportDeclaration(owner)) &&
            owner.moduleSpecifier === node) || ts.isExternalModuleReference(owner) ||
            (ts.isCallExpression(owner) && owner.expression.kind === ts.SyntaxKind.ImportKeyword &&
              owner.arguments[0] === node)
          if (specifier) {
            const file = checker.getSymbolAtLocation(node)?.declarations?.find(ts.isSourceFile)
            if (file && !file.isDeclarationFile && !program.isSourceFileFromExternalLibrary(file)) {
              const path = relative(dirname(source.fileName), jsName(file.fileName))
              return ts.factory.createStringLiteral(path.startsWith("../") ? path : "./" + path)
            }
          }
        }
        return ts.visitEachChild(node, visit, context)
      }
      return ts.visitNode(source, visit)
    }],
  }
}
