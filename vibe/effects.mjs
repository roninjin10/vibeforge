// Closed, synchronous numeric programs only. Every use, including all
// consumers outside the generator, must fit the grammar before imports go.
export function lowerEffects(ts, source) {
  const file = ts.createSourceFile("module.js", source, ts.ScriptTarget.Latest, true)
  const check = ok => { if (!ok) throw Error("unsupported synchronous Effect program") }
  const text = n => n.getText(file)
  const call = (n, name, arity) => n && ts.isCallExpression(n) && !n.questionDotToken &&
    text(n.expression) === name && n.arguments.length === arity
  const bindings = new Set(), services = new Set(), helpers = new Map()
  const edits = []
  const replace = (n, value) => edits.push([n.getStart(file), n.end, value])
  const names = new Set(["__vibeEffect", "Effect", "Context", "console", "__provided"])
  function bind(id) {
    check(ts.isIdentifier(id) && /^[a-zA-Z_]\w*$/.test(text(id)) && !names.has(text(id)))
    names.add(text(id))
    return text(id)
  }
  const unwrap = n => ts.isParenthesizedExpression(n) ? unwrap(n.expression) : n
  let uses = 0
  function numeric(node, scope, consumer = false) {
    const n = unwrap(node)
    if (ts.isNumericLiteral(n) || (ts.isIdentifier(n) && scope.has(text(n)))) return
    if (ts.isBinaryExpression(n) && ["+", "-", "*", "/", "%", "|", "^", "&", ">>", "<<", ">>>"].includes(text(n.operatorToken))) {
      numeric(n.left, scope, consumer)
      numeric(n.right, scope, consumer)
      return
    }
    if (ts.isPrefixUnaryExpression(n) && [ts.SyntaxKind.MinusToken, ts.SyntaxKind.TildeToken].includes(n.operator)) {
      numeric(n.operand, scope, consumer)
      return
    }
    check(consumer && call(n, "Effect.runSync", 1))
    let target = n.arguments[0], service
    if (call(target, "Effect.provideService", 3)) {
      service = text(target.arguments[1])
      check(services.has(service))
      numeric(target.arguments[2], scope)
      target = target.arguments[0]
    }
    check(ts.isCallExpression(target))
    const name = text(target.expression)
    check(helpers.has(name) && call(target, name, 1) && helpers.get(name) === service)
    numeric(target.arguments[0], scope)
    replace(n, name + "(" + text(target.arguments[0]) + (service ? ", " + text(n.arguments[0].arguments[2]) : "") + ")")
    uses++
  }
  function helper(fn) {
    check(!fn.modifiers && !fn.asteriskToken && fn.parameters.length === 1 && fn.body.statements.length === 1)
    const name = bind(fn.name), param = fn.parameters[0]
    check(!param.dotDotDotToken && !param.initializer)
    const local = new Set([bind(param.name)])
    const ret = fn.body.statements[0]
    check(ts.isReturnStatement(ret))
    const factory = ret.expression
    check(call(factory, "Effect.gen", 1) || (bindings.has("__vibeEffect") && call(factory, "__vibeEffect.gen", 1)))
    const generator = factory.arguments[0]
    check(ts.isFunctionExpression(generator) && !generator.modifiers && generator.asteriskToken &&
      !generator.name && !generator.parameters.length)
    const statements = [...generator.body.statements], last = statements.pop()
    check(last && ts.isReturnStatement(last) && last.expression)
    let service
    const body = []
    for (const stmt of statements) {
      check(ts.isVariableStatement(stmt) && stmt.declarationList.flags & ts.NodeFlags.Const &&
        stmt.declarationList.declarations.length === 1)
      const decl = stmt.declarationList.declarations[0], id = bind(decl.name)
      const y = unwrap(decl.initializer)
      check(ts.isYieldExpression(y) && y.asteriskToken)
      const op = y.expression
      if (call(op, "Effect.succeed", 1)) {
        numeric(op.arguments[0], local)
        body.push("const " + id + " = " + text(op.arguments[0]) + ";")
      } else {
        check(call(op, "Effect.service", 1) && !service && services.has(text(op.arguments[0])))
        service = text(op.arguments[0])
        body.push("const " + id + " = __provided;")
      }
      local.add(id)
    }
    numeric(last.expression, local)
    body.push(text(last))
    helpers.set(name, service)
    replace(fn, "function " + name + "(" + text(param.name) + (service ? ", __provided" : "") +
      ") {\n" + body.join("\n") + "\n}")
  }
  function variable(list, scope) {
    check(list.declarations.length === 1 && list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let))
    const decl = list.declarations[0]
    numeric(decl.initializer, scope, true)
    const name = bind(decl.name)
    scope.add(name)
    return name
  }
  function consume(stmt, scope) {
    if (ts.isVariableStatement(stmt) && !stmt.modifiers) return variable(stmt.declarationList, scope)
    if (ts.isForStatement(stmt)) {
      const inner = new Set(scope)
      check(ts.isVariableDeclarationList(stmt.initializer))
      const i = variable(stmt.initializer, inner), cond = stmt.condition
      check(ts.isBinaryExpression(cond) && text(cond.left) === i && text(cond.operatorToken) === "<" &&
        text(stmt.incrementor) === i + "++" && ts.isBlock(stmt.statement))
      numeric(cond.right, inner)
      for (const child of stmt.statement.statements) consume(child, inner)
      return
    }
    check(ts.isExpressionStatement(stmt))
    const expr = stmt.expression
    if (call(expr, "console.log", 1)) return numeric(expr.arguments[0], scope, true)
    check(ts.isBinaryExpression(expr) && text(expr.operatorToken) === "=" && scope.has(text(expr.left)))
    numeric(expr.right, scope, true)
  }
  const scope = new Set()
  for (const stmt of file.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause, imports = clause?.namedBindings
      check(imports && !clause.name && !stmt.attributes)
      if (ts.isNamespaceImport(imports)) {
        check(stmt.moduleSpecifier.text === "effect/Effect" && text(imports.name) === "__vibeEffect")
        bindings.add("__vibeEffect")
      } else {
        check(stmt.moduleSpecifier.text === "effect")
        for (const binding of imports.elements) {
          check(!binding.propertyName && ["Context", "Effect"].includes(text(binding.name)))
          bindings.add(text(binding.name))
        }
      }
      replace(stmt, "")
    } else if (ts.isClassDeclaration(stmt)) {
      const id = bind(stmt.name)
      check(bindings.has("Context") && !services.size && !stmt.modifiers && !stmt.members.length &&
        stmt.heritageClauses?.length === 1 && stmt.heritageClauses[0].types.length === 1)
      const service = stmt.heritageClauses[0].types[0].expression
      check(call(service, "Context.Service()", 1) && ts.isStringLiteral(service.arguments[0]))
      services.add(id)
      replace(stmt, "")
    } else if (ts.isFunctionDeclaration(stmt)) helper(stmt)
    else consume(stmt, scope)
  }
  check(uses && bindings.has("Effect") && !file.parseDiagnostics.length)
  for (const [start, end, value] of edits.reverse()) source = source.slice(0, start) + value + source.slice(end)
  return { js: source, uses }
}
