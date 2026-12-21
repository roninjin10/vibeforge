#!/usr/bin/env node
import { execFileSync } from "node:child_process"
import assert from "node:assert/strict"
const start = performance.now()
const value = execFileSync(process.argv[2], [], { encoding: "utf8", timeout: 30000 })
const ms = performance.now() - start
assert.equal(value.trim(), "-544692296")
console.log(JSON.stringify({ processesPerSecond: 1000 / ms }))
