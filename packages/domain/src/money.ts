export type Money = bigint & { readonly __brand?: undefined }

export function createMoney(amount: bigint): Money {
  return amount as Money
}

export function add(a: Money, b: Money): Money {
  return (a + b) as Money
}

export function subtract(a: Money, b: Money): Money {
  return (a - b) as Money
}

/**
 * Multiply amount by a fraction (numerator / denominator) with half-up rounding.
 * Half-up rounding: numbers with fractional part >= 0.5 round away from zero.
 */
export function multiplyByFraction(
  amount: Money,
  numerator: bigint,
  denominator: bigint,
): Money {
  if (denominator === 0n)
    throw new Error('Division by zero in multiplyByFraction')

  const product = amount * numerator
  const quotient = product / denominator
  const remainder = product % denominator

  if (remainder === 0n)
    return quotient as Money

  // Handle rounding half-up
  const absRemainder = remainder < 0n
    ? -remainder
    : remainder
  const absDenominator = denominator < 0n
    ? -denominator
    : denominator

  // Check if absRemainder * 2 >= absDenominator
  const doubleRemainder = absRemainder * 2n
  if (doubleRemainder >= absDenominator) {
    if (product > 0n) {
      return (quotient + 1n) as Money
    }
    else {
      return (quotient - 1n) as Money
    }
  }

  return quotient as Money
}
