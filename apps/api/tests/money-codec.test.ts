import { describe, expect, it } from 'vitest'
import { jsonToMoney } from '../src/lib/money-codec'

describe('money codec', () => {
  it('accepts integer strings and safe integers', () => {
    expect(jsonToMoney('9007199254740991')).toBe(9007199254740991n)
    expect(jsonToMoney(9007199254740991)).toBe(9007199254740991n)
  })

  it('rejects unsafe numeric integers', () => {
    expect(() => jsonToMoney(9007199254740992)).toThrow(/safe integer/i)
  })
})
