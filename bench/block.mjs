// Offline Guillotine receipt fixture. No mainnet data.
const from = "0x" + "11".repeat(20), to = "0x" + "22".repeat(20)
const zero = "0x" + "00".repeat(32), number = 26498000
const count = 1024, adds = 2048
// Base tx, PUSH1, repeated PUSH1 ADD, POP, STOP.
const gas = 21000 + 3 + adds * 6 + 2
const transactions = Array.from({length: count}, (_, nonce) => ({
  from, to, nonce, gas: 50000, gas_price: "0x2",
  expected_gas_used: gas, expected_status: true
}))
console.log(JSON.stringify({
  chain_id: 1, start_block: number, end_block: number, ancestor_hashes: {},
  total_transactions: count, total_gas_used: count * gas,
  codes: ["0x", "0x6001" + "600101".repeat(adds) + "5000"],
  accounts: [
    {address: from, nonce: 0, balance: "0x1000000000000000", exact_pre_start: true},
    {address: to, nonce: 1, balance: "0x0", code_id: 1, exact_pre_start: true}
  ],
  blocks: [{number, hash: zero, parent_hash: zero, timestamp: 1795679591,
    coinbase: "0x" + "33".repeat(20), gas_limit: 60000000, gas_used: count * gas,
    base_fee: "0x1", prev_randao: zero, transactions}]
}))
