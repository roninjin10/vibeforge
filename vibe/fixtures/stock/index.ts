import { bump } from "./add.js"
export function main(input: number): number {
  return ((bump(input) ^ 123) ^ 123) | 0
}
