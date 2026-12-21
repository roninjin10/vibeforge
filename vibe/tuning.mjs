const median = values => {
  const a = [...values].sort((a, b) => a - b)
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2
}
const geomean = values => Math.exp(values.reduce((n, x) => n + Math.log(x), 0) / values.length)
const positive = x => Number.isFinite(x) && x > 0
const keys = x => JSON.stringify(Object.keys(x).sort())

// A paired throughput ratio >1 is good. Bound regressions separately so a
// very fast route cannot mask a slower one. Build and size ratios are costs.
export function score(pairs, control, candidate) {
  if (pairs.length < 3) throw Error("need at least three pairs")
  const names = Object.keys(pairs[0][0])
  if (!names.length || pairs.some(row => row.length !== 2 ||
    row.some(sample => keys(sample) !== keys(pairs[0][0]) || !Object.values(sample).every(positive)))) {
    throw Error("inconsistent or invalid rates")
  }
  if (![control, candidate].every(x => positive(x.compileMs) && positive(x.bytes)))
    throw Error("invalid compiler measurements")
  const ratios = Object.fromEntries(names.map(k => [k, median(pairs.map(([a, b]) => b[k] / a[k]))]))
  const gains = pairs.map(([a, b]) => geomean(names.map(k => b[k] / a[k])))
  const throughput = geomean(Object.values(ratios))
  const compile = candidate.compileMs / control.compileMs
  const size = candidate.bytes / control.bytes
  const utility = throughput / (Math.max(1, compile) ** 0.15 * Math.max(1, size) ** 0.1)
  const wins = gains.filter(x => x > 1).length
  const accepted = utility >= 1.05 && wins * 3 >= pairs.length * 2 &&
    Math.min(...Object.values(ratios)) >= 0.95 && compile <= 1.5 && size <= 1.1
  return { ratios, throughput, compile, size, wins, utility, accepted }
}

export function proposals(family, history) {
  if (family === "effects") return [[{ kind: "effects" }]]
  if (family !== "http") throw Error("expected effects or http")
  const groups = { routes: ["root", "post", "id"], encode: ["encode"], decode: ["decode"] }
  const full = Object.keys(groups)
  const prior = history.findLast(h => h.result &&
    h.chain[0]?.features?.length === full.length)?.result.ratios
  const predicted = feature => Math.min(...groups[feature].map(k => prior?.[k] ?? 1))
  const subset = full.filter(k => predicted(k) > 1.05)
  const options = [full, subset, ...[...full].sort((a,b) => predicted(b)-predicted(a)).map(k => [k]),
    ["encode", "decode"], ["routes", "encode"], ["routes", "decode"]]
  return options.filter(features => features.length).map(features => [{ kind: "http", features }])
}

export function next(family, history) {
  return proposals(family, history).find(chain =>
    !history.some(row => JSON.stringify(row.chain) === JSON.stringify(chain)))
}
