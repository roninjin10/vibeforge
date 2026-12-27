import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"

// Stub git and npm so that setup runs without a network connection.
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "vibe-setup-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bin = join(root, "bin"), base = join(root, "project")
  mkdirSync(bin)
  writeFileSync(join(bin, "git"), `#!/bin/sh
case "$*" in
  *" fetch "*)
    if [ ! -e "$STUB/failed" ]; then touch "$STUB/failed"; exit 1; fi
    for sha; do :; done
    echo "$sha" > "$STUB/sha" ;;
  *" rev-parse "*) cat "$STUB/sha" ;;
esac
`, { mode: 0o755 })
  writeFileSync(join(bin, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  const run = () => spawnSync("bash", [join(import.meta.dirname, "setup-test.sh"), "--stock", base], {
    cwd: root, encoding: "utf8", timeout: 30000,
    env: { ...process.env, STUB: root, PATH: bin + ":" + process.env.PATH },
  })
  return { base, run }
}

test("setup can be retried after a failed fetch and keeps a completed project", t => {
  const { base, run } = setup(t)
  assert.notEqual(run().status, 0)
  const retry = run()
  assert.equal(retry.status, 0, retry.stderr)
  assert.ok(existsSync(join(base, "package.json")))
})

test("setup leaves an existing directory alone and names it", t => {
  const { base, run } = setup(t)
  mkdirSync(base)
  writeFileSync(join(base, "keep"), "mine")
  const result = run()
  assert.notEqual(result.status, 0)
  assert.ok(result.stderr.includes(base))
  assert.equal(readFileSync(join(base, "keep"), "utf8"), "mine")
})
