import { channels } from "./words.js"

function entry(i: number, j: number) {
  const k = i + j
  return 1 / (k * (k + 1) / 2 + i + 1)
}

function multiply(v: Float64Array, out: Float64Array, transpose: boolean) {
  for (let i = 0; i < v.length; i++) {
    let sum = 0
    for (let j = 0; j < v.length; j++)
      sum += v[j] * (transpose ? entry(j, i) : entry(i, j))
    out[i] = sum
  }
}

function spectral(n: number) {
  const u = new Float64Array(n).fill(1), v = new Float64Array(n), tmp = new Float64Array(n)
  for (let i = 0; i < 10; i++) {
    multiply(u, tmp, false)
    multiply(tmp, v, true)
    multiply(v, tmp, false)
    multiply(tmp, u, true)
  }
  let uv = 0, vv = 0
  for (let i = 0; i < n; i++) {
    uv += u[i] * v[i]
    vv += v[i] * v[i]
  }
  return Math.sqrt(uv / vv)
}

function fannkuch(n: number) {
  const perm = new Int32Array(n), work = new Int32Array(n), count = new Int32Array(n)
  for (let i = 0; i < n; i++) perm[i] = i
  let checksum = 0, maximum = 0, sign = 1
  while (true) {
    for (let i = 0; i < n; i++) work[i] = perm[i]
    let flips = 0
    while (work[0]) {
      for (let a = 0, b = work[0]; a < b; a++, b--) {
        const x = work[a]
        work[a] = work[b]
        work[b] = x
      }
      flips++
    }
    maximum = Math.max(maximum, flips)
    checksum += flips * sign
    sign = -sign
    let r = 1
    for (; r < n; r++) {
      const first = perm[0]
      for (let j = 0; j < r; j++) perm[j] = perm[j+1]
      perm[r] = first
      if (++count[r] <= r) break
      count[r] = 0
    }
    if (r === n) return [checksum, maximum]
  }
}

let pixels = new Uint32Array(0)
for await (const line of console as unknown as AsyncIterable<string>) {
  if (!line.trim()) continue
  const [task, size] = line.trim().split(" ")
  const n = Number(size)
  if (!Number.isInteger(n) || n < 1 || n > (task === "pixels" ? 16777216 : task === "spectral" ? 5500 : 12))
    throw Error("invalid size")
  if (task === "pixels") {
    if (pixels.length !== n) pixels = new Uint32Array(n)
    for (let i = 0; i < n; i++) pixels[i] = Math.imul(i, 1664525) + 1013904223
    const start = performance.now()
    for (let i = 0; i < n; i++) pixels[i] = channels(pixels[i])
    const elapsed = performance.now() - start
    let sum = 0
    for (let i = 0; i < n; i++) sum = (Math.imul(sum, 31) + pixels[i]) >>> 0
    console.log(elapsed + " " + sum)
  } else if (task === "spectral") {
    const start = performance.now()
    const answer = spectral(n)
    console.log((performance.now() - start) + " " + answer.toFixed(9))
  } else if (task === "fannkuch") {
    const start = performance.now()
    const result = fannkuch(n)
    console.log((performance.now() - start) + " " + result.join(" "))
  } else throw Error("invalid task")
}
