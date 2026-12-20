export function endian(x: number): number {
  return (x << 24) | ((x & 0xff00) << 8) | ((x >>> 8) & 0xff00) | (x >>> 24)
}

export function rotate(x: number): number {
  return (x << 11) | (x >>> 21)
}

export function address(x: number): number {
  return ((((x << 2) + x) | 0) + 12) | 0
}

// Swap the red and blue channels of a packed 32-bit pixel.
export function channels(x: number): number {
  return (x & -16711936) | ((x & 255) << 16) | ((x >>> 16) & 255)
}
