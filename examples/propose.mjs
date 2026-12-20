#!/usr/bin/env node
import {readFileSync} from "node:fs"
const {round, chain} = JSON.parse(readFileSync(0, "utf8"))
const xor = "i32 (xor (xor x y) y) = (xor x (xor y y)) = x"
const add = "i32 (add x 0) = x"
console.log(JSON.stringify(round === 1 ? [add] : round === 2 ? [...chain, "i32 (xor x y) = x"] : [xor, add]))
