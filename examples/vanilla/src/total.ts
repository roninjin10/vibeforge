type Item = { cents: number, quantity: number }

export function total(items: Item[]): number {
  return items.reduce((sum, item) => sum + item.cents * item.quantity, 0)
}
