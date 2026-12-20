#!/usr/bin/env node
import {readFileSync} from "node:fs"
const {round, chain, library} = JSON.parse(readFileSync(0,"utf8"))
const rule = library[round-1]
console.log(JSON.stringify(rule ? [...chain, rule] : chain))
