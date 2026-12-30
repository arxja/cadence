import type { Money } from '@cadence/domain'

export class InvalidMoneyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidMoneyError'
  }
}

export function moneyToJson(amount: Money): string {
  return amount.toString()
}

export function prepareJson(obj: unknown): unknown {
  return JSON.parse(
    JSON.stringify(obj, (_, v) => (typeof v === 'bigint'
      ? v.toString()
      : v)),
  )
}

export function jsonToMoney(value: unknown): Money {
  if (typeof value === 'bigint') {
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new InvalidMoneyError(`Money amount must be an integer, got float ${value}`)
    }
    return BigInt(value)
  }
  if (typeof value === 'string') {
    if (!/^-?\d+$/.test(value)) {
      throw new InvalidMoneyError(`Money amount must be an integer string, got '${value}'`)
    }
    return BigInt(value)
  }
  throw new InvalidMoneyError(`Invalid money value type: ${typeof value}`)
}
