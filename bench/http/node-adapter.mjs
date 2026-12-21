// Preserve the TypeScript handlers. Node needs its own HTTP and hash APIs.
import { readFileSync, writeFileSync } from "node:fs"
const app = readFileSync("ts/app.ts", "utf8")
const adapter = app.slice(0, app.lastIndexOf("Bun.serve("))
  .replace("new Bun.CryptoHasher('sha256')", "createHash('sha256')")
writeFileSync("ts/node.ts",
  'import {serve} from "@hono/node-server"\nimport {createHash} from "node:crypto"\n' +
  adapter + 'serve({fetch:app.fetch,hostname:"127.0.0.1",port:3000})\n')
