// Work on VibeLang's final, checked program. Syntax plugins own all parsing
// before this boundary, including resolution of virtual .vibe.ts paths.
import { createRequire } from "node:module"
import { dirname, join, relative, resolve, isAbsolute } from "node:path"
import { pathToFileURL } from "node:url"
import { readFileSync } from "node:fs"

export async function project(entry, config, kernel) {
  const root = dirname(config)
  const require = createRequire(config)
  const pkg = require.resolve("vibelang/package.json")
  const load = (name) => import(pathToFileURL(join(dirname(pkg), "core", name + ".mjs")))
  const { loadPlugins } = await load("index")
  const { languageConfig, createProject, configureCompilerHost, toVirtual } = await load("project")
  const ts = createRequire(pkg)("typescript")
  const lang = languageConfig(config, root)
  const plugins = lang ? await loadPlugins(lang) : []
  const ctx = { configFileName: config }
  const { host, physical, remap, pluginDiagnostics } = createProject(plugins, ts.sys, ctx)
  const fail = (ds) => {
    if (ds.length)
      throw Error(
        ts.formatDiagnostics(ds.map(remap), {
          getCanonicalFileName: (s) => s,
          getCurrentDirectory: () => root,
          getNewLine: () => "\n",
        }),
      )
  }
  const settings = ts.getParsedCommandLineOfConfigFile(
    config,
    {},
    {
      ...host,
      onUnRecoverableConfigFileDiagnostic: (d) => fail([d]),
    },
  )
  fail(settings.errors)
  const options = (ctx.compilerOptions = {
    ...settings.options,
    noEmit: false,
    emitDeclarationOnly: false,
    inlineSourceMap: false,
    sourceMap: false,
    declarationMap: false,
    outDir: join(root, ".irforge-virtual"),
  })
  const program = ts.createProgram({
    rootNames: settings.fileNames.map(toVirtual),
    options,
    host: configureCompilerHost(options, host),
    projectReferences: settings.projectReferences,
  })
  fail([...pluginDiagnostics(program), ...ts.getPreEmitDiagnostics(program)])
  const source = program.getSourceFile(toVirtual(entry))
  if (!source) throw Error("entry not included in " + config)
  const modules = [],
    names = new Set()
  let start
  const emit = program.emit(undefined, (file, js, bom, onError, sources) => {
    if (!/\.(?:[cm]?js|json)$/.test(file)) return
    const path = relative(options.outDir, file)
    if (isAbsolute(path) || path.startsWith("..") || names.has(path)) throw Error("invalid emit path " + path)
    names.add(path)
    const files = (sources ?? []).map((f) => relative(root, physical(f.fileName)))
    if (sources?.some((s) => s.fileName === source.fileName)) start = path
    modules.push({ path, files, js })
  })
  fail(emit.diagnostics)
  if (!start || emit.emitSkipped) throw Error("VibeLang emitted no executable entry")
  const sources = program
    .getSourceFiles()
    .filter((f) => !f.isDeclarationFile && !program.isSourceFileFromExternalLibrary(f))
    .map((f) => ({ name: relative(root, physical(f.fileName)), typescript: f.text }))
  const info = {
    entry: start,
    modules,
    sources,
    plugins: plugins.map((p) => p.plugin.name),
    typescript: ts.version,
    vibelang: JSON.parse(readFileSync(pkg)).version,
    compilerOptions: ts.convertToTSConfig(settings, config, ts.sys).compilerOptions,
  }
  if (kernel) info.expr = lowerKernel(ts, program, source, kernel)
  return info
}

// Native ABI is intentionally explicit: one pure export called on an int32.
// Never infer integer semantics from a TypeScript 'number' annotation alone.
function lowerKernel(ts, program, source, name) {
  const check = program.getTypeChecker()
  const symbol = (node) => {
    const s = check.getSymbolAtLocation(node)
    return s && s.flags & ts.SymbolFlags.Alias ? check.getAliasedSymbol(s) : s
  }
  const exported = check.getExportsOfModule(source.symbol).find((s) => s.name === name)
  const fn = exported?.valueDeclaration
  const reject = (node) => {
    throw Error("unsupported native expression: " + (node?.getText().slice(0, 140) ?? name))
  }
  // Avoid skipping initialization side effects or binding a replaced function.
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue
    for (const statement of file.statements) {
      if (
        ts.isFunctionDeclaration(statement) ||
        ts.isTypeAliasDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement)
      )
        continue
      if (
        ts.isImportDeclaration(statement) &&
        statement.importClause &&
        (statement.importClause.isTypeOnly || statement.moduleSpecifier.text.startsWith("."))
      )
        continue
      reject(statement)
    }
  }
  let budget = 512
  const ops = new Map(
    Object.entries({
      "+": "add",
      "-": "sub",
      "^": "xor",
      "|": "or",
      "&": "and",
      "<<": "shl",
      ">>": "shr",
      ">>>": "ushr",
    }),
  )
  function call(decl, arg, depth) {
    if (
      !decl ||
      !ts.isFunctionDeclaration(decl) ||
      !decl.body ||
      decl.asteriskToken ||
      decl.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ||
      decl.parameters.length !== 1 ||
      decl.body.statements.length !== 1 ||
      !ts.isReturnStatement(decl.body.statements[0]) ||
      depth > 24
    )
      reject(decl)
    const p = decl.parameters[0]
    if (
      !ts.isIdentifier(p.name) ||
      p.initializer ||
      p.dotDotDotToken ||
      check.getTypeAtLocation(p).flags !== ts.TypeFlags.Number
    )
      reject(p)
    const param = symbol(p.name)
    function lower(n) {
      if (!n || --budget < 0) reject(n)
      if (ts.isParenthesizedExpression(n)) return lower(n.expression)
      if (ts.isIdentifier(n) && symbol(n) === param) return arg
      if (ts.isNumericLiteral(n)) {
        const v = Number(n.text)
        if (v === (v | 0)) return { value: v, signed: true }
      }
      if (
        ts.isPrefixUnaryExpression(n) &&
        n.operator === ts.SyntaxKind.MinusToken &&
        ts.isNumericLiteral(n.operand)
      ) {
        const v = -Number(n.operand.text)
        if (v === (v | 0)) return { value: v, signed: true }
      }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.arguments.length === 1)
        return call(symbol(n.expression)?.valueDeclaration, lower(n.arguments[0]), depth + 1)
      if (!ts.isBinaryExpression(n)) reject(n)
      const op = ops.get(n.operatorToken.getText())
      if (!op) reject(n)
      const a = lower(n.left),
        b = lower(n.right)
      // +/- of int32 operands is exact in binary64. Require narrowing
      // before another arithmetic op so rounding can never enter the model.
      if ((op === "add" || op === "sub") && (!a.signed || !b.signed)) reject(n)
      return { value: [op, a.value, b.value], signed: !["add", "sub", "ushr"].includes(op) }
    }
    return lower(decl.body.statements[0].expression)
  }
  const result = call(fn, { value: "x", signed: true }, 0)
  if (!result.signed) throw Error("kernel must return a signed int32, for example (x + 1) | 0")
  return result.value
}
