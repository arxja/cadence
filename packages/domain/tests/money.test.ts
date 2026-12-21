import { describe, expect, it } from 'vitest'
import { add, multiplyByFraction, subtract } from '../src/money'

describe('money', () => {
  it('adds and subtracts correctly', () => {
    expect(add(100n, 50n)).toBe(150n)
    expect(subtract(100n, 30n)).toBe(70n)
  })

  it('multiplies by fraction with half-up rounding (required test case)', () => {
    expect(multiplyByFraction(3000n, 15n, 30n)).toBe(1500n)
  })

  it('rounds half-up correctly', () => {
    // 10 / 3 = 3.333... rounds down to 3
    expect(multiplyByFraction(10n, 1n, 3n)).toBe(3n)
    // 20 / 3 = 6.666... rounds up to 7
    expect(multiplyByFraction(20n, 1n, 3n)).toBe(7n)
    // Exactly half: 5 / 2 = 2.5 rounds up to 3
    expect(multiplyByFraction(5n, 1n, 2n)).toBe(3n)
    // Negative half: -5 / 2 = -2.5 rounds away from zero to -3
    expect(multiplyByFraction(-5n, 1n, 2n)).toBe(-3n)
  })
})
