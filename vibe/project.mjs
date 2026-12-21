// Work on VibeLang's final, checked program. Syntax plugins own all parsing
// before this boundary, including resolution of virtual .vibe.ts paths.
import { aliasTransformer, frontendFor } from "./frontend.mjs"
import { dirname, join, relative, resolve, isAbsolute } from "node:path"
import { fileURLToPath } from "node:url"
import { readFileSync } from "node:fs"

import { digest, fileHash, record } from "./cache.mjs"

// Replay filesystem observations rather than relying on timestamps or a
// list of successful imports. A previously missing path may change resolution.
function observe(system) {
  const host = { ...system }
  const reads = new Map()
  const methods = ["readFile", "fileExists", "directoryExists", "readDirectory", "getDirectories", "realpath"]
  function fingerprint(name, result) {
    return name === "readFile" && result !== undefined ? digest(result) : result
  }
  for (const name of methods) {
    host[name] = (...args) => {
      const result = system[name](...args)
      reads.set(JSON.stringify([name, ...args]), fingerprint(name, result))
      return result
    }
  }
  return {
    host,
    snapshot: () => [...reads],
    matches(snapshot) {
      return snapshot.every(([request, expected]) => {
        const [name, ...args] = JSON.parse(request)
        if (!methods.includes(name)) return false
        const result = system[name](...args.map((x) => x === null ? undefined : x))
        return JSON.stringify(fingerprint(name, result) ?? null) === JSON.stringify(expected)
      })
    },
  }
}

export async function project(entry, config, kernel, incremental) {
  const root = dirname(config)
  const session = incremental?.session
  const { pkg, ts, inputs, loadPlugins, languageConfig, createProject, configureCompilerHost, toVirtual } =
    await frontendFor(entry, config)
  const lang = languageConfig(config, root)
  const plugins = lang ? await loadPlugins(lang, (path) => inputs.push(path), (url) => {
    inputs.push(fileURLToPath(url))
    return import(url)
  }) : []
  let receipt, trace
  if (incremental) {
    const key = digest(JSON.stringify([
      incremental.id, process.cwd(), process.version, process.platform, entry, config, kernel, ts.version,
      ...[import.meta.filename, join(import.meta.dirname, "cache.mjs"), ...inputs].map(p => [p, fileHash(p)]),
    ]))
    if (session) {
      if (session.projectKey && session.projectKey !== key)
        throw Error("plugin or compiler input changed, restart the session")
      session.projectKey = key
    }
    receipt = record(incremental.state, "checked-" + key)
    trace = observe(ts.sys)
    const previous = receipt.read()
    if (previous && trace.matches(previous.reads)) {
      incremental.frontend.reused = true
      return previous.info
    }
  }
  const ctx = { configFileName: config }
  const { host, physical, remap, pluginDiagnostics } = createProject(plugins, trace?.host ?? ts.sys, ctx)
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
    rootDir: settings.options.rootDir ?? root,
    // noEmit projects commonly import .ts files. The staged tree contains JS.
    ...(settings.options.allowImportingTsExtensions && { rewriteRelativeImportExtensions: true }),
    emitDeclarationOnly: false,
    inlineSourceMap: false,
    sourceMap: false,
    declarationMap: false,
    outDir: join(root, ".irforge-virtual"),
  })
  const compilerHost = configureCompilerHost(options, host)
  if (trace) {
    compilerHost.directoryExists = trace.host.directoryExists
    compilerHost.getDirectories = trace.host.getDirectories
  }
  if (session) {
    // Reuse parse trees only. Resolve names afresh (including negative
    // lookups) and ask TypeScript and the plugins for all diagnostics.
    const files = new Map()
    const prior = session.trees
    const optionKey = digest(JSON.stringify(options))
    incremental.frontend.reusedTrees = 0
    compilerHost.getSourceFile = (path, language) => {
      const text = host.readFile(path)
      if (text === undefined) return
      const key = digest(JSON.stringify([optionKey, language, text]))
      const previous = prior?.get(path)
      if (previous?.key === key) {
        files.set(path, previous)
        incremental.frontend.reusedTrees++
        return previous.source
      }
      const source = ts.createSourceFile(path, text, language)
      files.set(path, { key, source })
      return source
    }
    session.trees = files
  }
  const program = ts.createProgram({
    rootNames: settings.fileNames.map(toVirtual),
    options,
    host: compilerHost,
    projectReferences: settings.projectReferences,
  })
  fail([...pluginDiagnostics(program), ...ts.getPreEmitDiagnostics(program)])
  const source = program.getSourceFile(toVirtual(entry))
  if (!source) throw Error("entry not included in " + config)
  const modules = [],
    names = new Set()
  let start
  const emit = program.emit(undefined, (file, js, bom, onError, sources) => {
    if (!/\.(?:[cm]?js|jsx|json)$/.test(file)) return
    const path = relative(options.outDir, file)
    if (isAbsolute(path) || path.startsWith("..") || names.has(path)) throw Error("invalid emit path " + path)
    names.add(path)
    const files = (sources ?? []).map((f) => relative(root, physical(f.fileName)))
    if (sources?.some((s) => s.fileName === source.fileName)) start = path
    modules.push({ path, files, js })
  }, undefined, false, aliasTransformer(ts, program, options))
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
    vibelang: pkg ? JSON.parse(readFileSync(pkg)).version : null,
    extends: (settings.options.configFile?.extendedSourceFiles ?? []).map(p => relative(root, p)),
    declarations: program.getSourceFiles()
      .filter(f => f.isDeclarationFile && !program.isSourceFileDefaultLibrary(f) &&
        !program.isSourceFileFromExternalLibrary(f))
      .map(f => relative(root, f.fileName)),
    compilerOptions: ts.convertToTSConfig(settings, config, ts.sys).compilerOptions,
  }
  if (kernel) info.expr = lowerKernel(ts, program, source, kernel, incremental)
  if (trace) {
    // The Smithers syntax plugin also consults the containing package scope.
    for (const source of sources) {
      for (let dir = dirname(resolve(root, source.name)); ; dir = dirname(dir)) {
        if (trace.host.readFile(join(dir, "package.json")) !== undefined || dir === dirname(dir)) break
      }
    }
    receipt.write({ reads: trace.snapshot(), info })
  }
  return info
}

// Native ABI is intentionally explicit: one pure export called on an int32.
// Never infer integer semantics from a TypeScript 'number' annotation alone.
function lowerKernel(ts, program, source, name, incremental) {
  const check = program.getTypeChecker()
  const symbol = (node) => {
    const s = check.getSymbolAtLocation(node)
    return s && s.flags & ts.SymbolFlags.Alias ? check.getAliasedSymbol(s) : s
  }
  if (!source.symbol) throw Error("entry has no exported kernel: " + name)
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
  const stats = { reused: [], lowered: [] }
  if (incremental) incremental.frontend.functions = stats
  const summaries = new Map()
  const version = fileHash(import.meta.filename)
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
  // Intern an expression with a symbolic parameter. The content identity
  // includes every resolved callee, independently of the argument at a site.
  // Rebind only after checking signedness, never across a dynamic dispatch.
  function instantiate(tree, arg) {
    if (!Array.isArray(tree)) return tree === "x" ? arg : tree
    return [tree[0], instantiate(tree[1], arg), instantiate(tree[2], arg)]
  }
  function resolveBody(decl, depth) {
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
    const calls = new Map()
    const links = []
    function scan(n) {
      if (--budget < 0) reject(n)
      if (ts.isCallExpression(n)) {
        if (!ts.isIdentifier(n.expression) || n.arguments.length !== 1 || n.questionDotToken) reject(n)
        const target = symbol(n.expression)?.valueDeclaration
        // Summary keys depend on the resolved declaration, even after
        // import rebinding. Defer actual instantiation to lower().
        if (!target || !ts.isFunctionDeclaration(target)) reject(n)
        const callee = resolveBody(target, depth + 1)
        calls.set(n, callee)
        links.push(callee.id)
      } else if (ts.isIdentifier(n) && symbol(n) !== param) reject(n)
      if (ts.isCallExpression(n)) scan(n.arguments[0])
      else ts.forEachChild(n, scan)
    }
    const expression = decl.body.statements[0].expression
    if (!expression) reject(decl)
    scan(expression)
    const id = digest(JSON.stringify([version, decl.getText(), links]))
    return { id, expression, calls, param, label: decl.name?.text ?? name }
  }

  function call({ id, expression, calls, param, label }, arg) {
    const key = digest(JSON.stringify([id, arg.signed]))
    const file = incremental && record(join(incremental.state, "functions"), key)
    const previous = summaries.get(key) ?? file?.read()
    const apply = (summary) => {
      summaries.set(key, summary)
      return { value: instantiate(summary.value, arg.value), signed: summary.signed }
    }
    if (previous) {
      stats.reused.push(label)
      return apply(previous)
    }
    function lower(n) {
      if (!n) reject(n)
      if (ts.isParenthesizedExpression(n)) return lower(n.expression)
      if (ts.isIdentifier(n) && symbol(n) === param) return { value: "x", signed: arg.signed }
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
      if (ts.isCallExpression(n)) {
        return call(calls.get(n), lower(n.arguments[0]))
      }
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
    const summary = lower(expression)
    // Bound expanded trees before persisting them or handing them to callers.
    let remaining = 2048
    function checkSize(v, d) {
      if (--remaining < 0 || d > 64) reject(decl)
      if (Array.isArray(v)) { checkSize(v[1], d+1); checkSize(v[2], d+1) }
    }
    checkSize(summary.value, 1)
    stats.lowered.push(label)
    file?.write(summary)
    return apply(summary)
  }
  const result = call(resolveBody(fn, 0), { value: "x", signed: true })
  if (!result.signed) throw Error("kernel must return a signed int32, for example (x + 1) | 0")
  return result.value
}
