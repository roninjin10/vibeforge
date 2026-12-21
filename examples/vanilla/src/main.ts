import { total } from "./total.ts"
import items from "./items.json"

console.log(`Total: $${(total(items) / 100).toFixed(2)}`)
