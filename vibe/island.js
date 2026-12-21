// Bundled into the standalone executable. The native image is private for
// the duration of dlopen. No persistent file or shared library search path.
import { dlopen, ptr } from "bun:ffi"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
function __irLoad() {
  const dir = mkdtempSync(join(tmpdir(), "irforge-"))
  try {
    const file = join(dir, process.platform === "darwin" ? "projection.dylib" : "projection.so")
    writeFileSync(file, Buffer.from("__IR_IMAGE__", "base64"), { flag: "wx", mode: 0o700 })
    return dlopen(file, { ir_reduce: {
      args: ["ptr", "u32", "u32", "u32", "ptr", "u32"], returns: "i32"
    } })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
const __irLibrary = __irLoad()
async function __irLarge(data, count, limit) {
  const frame = new Uint8Array(160)
  for (let offset = 0; offset < data.length; offset += 65536) {
    const part = data.subarray(offset, offset + 65536)
    const final = offset + part.length === data.length
    const result = __irLibrary.symbols.ir_reduce(ptr(part), part.length, count, limit, ptr(frame), +final)
    if (result !== -2) return result
    await Bun.sleep(0)
  }
  return -1
}
