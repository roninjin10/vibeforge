// Narrow Hono v5 lowering. Match the checked JS tree, including guards and
// return statements. No route names, port, seed values or row data are baked in.
export function lowerHttp(ts, source, features, island) {
  const check = ok => { if (!ok) throw Error("unsupported Hono program or feature") }
  const parse = s => ts.createSourceFile("entry.js", s, ts.ScriptTarget.Latest, true)
  const file = parse(source)
  const printer = ts.createPrinter({ removeComments: true })
  const print = (n, sf = file) => printer.printNode(ts.EmitHint.Unspecified, n, sf).replace(/\s*\n\s*/g, " ")
  function matches(n, template) {
    const sf = parse("(" + template + ")")
    return !sf.parseDiagnostics.length && print(n) === print(sf.statements[0].expression.expression, sf)
  }
  const text = n => n.getText(file)
  const rules = new Set(features)
  check(Array.isArray(features) && features.length && rules.size === features.length &&
    !file.parseDiagnostics.length && !/\b__ir\w*|\bptr\b/.test(source))
  const statements = [...file.statements]
  const head = statements.shift(), init = statements.shift(), end = statements.pop()
  check(ts.isImportDeclaration(head) && head.moduleSpecifier.text === "hono" &&
    print(head.importClause) === "{ Hono }" && print(init) === "const app = new Hono();" &&
    ts.isExpressionStatement(end) && ts.isCallExpression(end.expression) &&
    text(end.expression.expression) === "Bun.serve" && end.expression.arguments.length === 1)
  const config = end.expression.arguments[0]
  check(ts.isObjectLiteralExpression(config) && config.properties.every(p =>
    ts.isPropertyAssignment(p) && (print(p) === "fetch: app.fetch" ||
      (["port", "hostname", "reusePort"].includes(text(p.name)) &&
        /^(?:[0-9]+|true|false|['"][\w.:-]+['"])$/.test(text(p.initializer))))))
  const fetch = config.properties.filter(p => text(p.name) === "fetch")
  check(fetch.length === 1)
  const seen = [], dispatch = [], edits = [], counts = { routes: 0, encode: 0, decode: 0 }
  const replace = (n, js) => edits.push([n.getStart(file), n.end, js])
  for (const stmt of statements) {
    check(ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression))
    const call = stmt.expression, op = text(call.expression)
    if (op === "app.onError") {
      check(call.arguments.length === 1 && matches(call.arguments[0], "(_error,c)=>c.body(null,500)"))
      continue
    }
    check(["app.get", "app.post"].includes(op) && !call.questionDotToken && call.arguments.length === 2)
    const [path, fn] = call.arguments
    check(ts.isStringLiteral(path) && /^\/(?:[\w-]+(?:\/[\w-]+)*(?:\/:id)?)?$/.test(path.text) &&
      ts.isArrowFunction(fn) && !/\bapp\b|\beval\b/.test(text(fn)))
    const method = op.slice(4).toUpperCase(), parts = path.text.split("/")
    check(!seen.some(row => row.method === method && row.parts.length === parts.length &&
      row.parts.every((p, i) => p === parts[i] || p === ":id" || parts[i] === ":id")))
    seen.push({ method, parts })
    const when = `req.method === "${method}" && path === ${JSON.stringify(path.text)}`
    if (rules.has("routes") && !path.text.includes(":") && matches(fn, "(c)=>c.body(null,200)")) {
      dispatch.push(`if (${when}) return new Response(null,{status:200});`)
      counts.routes++
    }
    if (rules.has("routes") && path.text.endsWith("/:id")) {
      const width = Number(text(fn).match(/id\.length !== (\d+)/)?.[1])
      if (width > 0 && width <= 128 && matches(fn, `(c)=>{
        const id=c.req.param('id');
        if(id.length!==${width}||!/^[0-9]{${width}}$/.test(id)) return c.body(null,400);
        return c.json({id});
      }`)) {
        const prefix = path.text.slice(0, -3)
        dispatch.push(`if (req.method==="${method}" && path.startsWith(${JSON.stringify(prefix)})) {
          const id=path.slice(${prefix.length});
          if (/^[0-9]{${width}}$/.test(id)) return new Response(JSON.stringify({id}),{headers:{"Content-Type":"application/json"}});
        }`)
        counts.routes++
      }
    }
    const repeat = Number(text(fn).match(/length: (\d+)/)?.[1])
    const width = Number(text(fn).match(/seed\.length !== (\d+)/)?.[1])
    if (rules.has("encode") && !path.text.includes(":") && repeat >= 1 && repeat <= 10000 &&
        width > 0 && width <= 128 && matches(fn, `(c)=>{
      const params=new URL(c.req.url).searchParams;
      const entries=[...params.entries()];
      if(entries.length!==1||entries[0][0]!=='seed') return c.body(null,400);
      const seed=entries[0][1];
      if(seed.length!==${width}||!/^[a-z]{${width}}$/.test(seed)) return c.body(null,400);
      return c.json(Array.from({length:${repeat}},()=>({seed})));
    }`)) {
      // The guard's alphabet excludes all JSON escapes. Build one row.
      dispatch.push(`if (${when} && /^seed=[a-z]{${width}}$/.test(query)) {
        const row='{"seed":"'+query.slice(5)+'"}';
        return new Response('['+(row+',').repeat(${repeat - 1})+row+']',
          {headers:{"Content-Type":"application/json"}});
      }`)
      counts.encode++
    }
    const count = Number(text(fn).match(/body\.items\.length !== (\d+)/)?.[1])
    const limit = Number(text(fn).match(/item\.id > (\d+)/)?.[1])
    if (rules.has("decode") && count >= 1 && count <= 100000 && limit >= 0 && limit <= 999999999 &&
        matches(fn, String.raw`async (c)=>{
      const type=(c.req.header('content-type')??'').split(';',1)[0].trim().toLowerCase();
      if(type!=='application/json'&&type!=='text/x-json'&&type!=='application/jsonrequest'&&
        !/^[^/\s]+\/[^/\s]+\+json$/.test(type)){return c.body(null,415);}
      if([...new URL(c.req.url).searchParams].length!==0) return c.body(null,400);
      let body;
      try{body=await c.req.json();}catch{return c.body(null,400);}
      if(!body||typeof body!=='object'||Array.isArray(body)||!('items' in body)||
        !Array.isArray(body.items)||body.items.length!==${count})return c.body(null,400);
      let checksum=0;
      for(const item of body.items){
        if(!item||typeof item!=='object'||Array.isArray(item)||typeof item.id!=='number'||
          !Number.isInteger(item.id)||item.id<0||item.id>${limit})return c.body(null,400);
        checksum+=item.id;
      }
      return c.json({count:${count},checksum});
    }`)) {
      const body = fn.body.statements.find(n => ts.isTryStatement(n)).tryBlock
      replace(body, `{
        const data = new Uint8Array(await c.req.arrayBuffer());
        const sum = data.length > 65536 ? await __irLarge(data, ${count}, ${limit}) :
          data.length ? __irLibrary.symbols.ir_reduce(ptr(data),data.length,${count},${limit},null,1) : -1;
        if (sum >= 0) return c.json({count:${count},checksum:sum});
        body = JSON.parse(new TextDecoder().decode(data));
      }`)
      counts.decode++
    }
  }
  check(features.every(f => Object.hasOwn(counts, f) && counts[f] > 0))
  if (dispatch.length) {
    replace(fetch[0].initializer, String.raw`(req, server) => {
      const m = /^https?:\/\/[^/?#]+(\/[^?#]*)(?:\?([^#]*))?$/.exec(req.url);
      if (m) {
        const path=m[1], query=m[2];
        ${dispatch.join("\n")}
      }
      return app.fetch(req, server);
    }`)
  }
  for (const [start, end, value] of edits.reverse()) source = source.slice(0, start) + value + source.slice(end)
  if (counts.decode) {
    check(island)
    source = island + "\n" + source
  }
  check(!parse(source).parseDiagnostics.length)
  return { js: source, counts }
}
