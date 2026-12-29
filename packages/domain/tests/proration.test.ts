import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { createMoney } from '../src/money'
import { calculateProration, calculateProrationFromDates } from '../src/proration'

describe('proration domain logic', () => {
  it('matches the worked example ($30 -> $60 with 15/30 days -> credit 15.00, charge 30.00, net 15.00)', () => {
    const oldAmount = createMoney(3000n) // $30.00
    const newAmount = createMoney(6000n) // $60.00
    const totalDays = 30n
    const remainingDays = 15n

    const result = calculateProration(
      { unitAmount: oldAmount, totalDays, remainingDays },
      { unitAmount: newAmount, totalDays, remainingDays },
    )

    expect(result.creditAmount).toBe(1500n) // $15.00 credit
    expect(result.chargeAmount).toBe(3000n) // $30.00 charge
    expect(result.netAmount).toBe(1500n) // $15.00 net
  })

  it('handles mid-cycle downgrade correctly ($60 -> $30 with 15/30 days -> credit 30.00, charge 15.00, net -15.00)', () => {
    const oldAmount = createMoney(6000n) // $60.00
    const newAmount = createMoney(3000n) // $30.00
    const totalDays = 30n
    const remainingDays = 15n

    const result = calculateProration(
      { unitAmount: oldAmount, totalDays, remainingDays },
      { unitAmount: newAmount, totalDays, remainingDays },
    )

    expect(result.creditAmount).toBe(3000n) // $30.00 credit
    expect(result.chargeAmount).toBe(1500n) // $15.00 charge
    expect(result.netAmount).toBe(-1500n) // -$15.00 net (credit balance / refund)
  })

  it('handles quantity-change scenario correctly (e.g. 1 seat ($10) -> 3 seats ($30) with 10/30 days)', () => {
    // 1 seat at $10.00 (1000n) -> 3 seats at $30.00 (3000n)
    const oldAmount = createMoney(1000n)
    const newAmount = createMoney(3000n)
    const totalDays = 30n
    const remainingDays = 10n

    const result = calculateProration(
      { unitAmount: oldAmount, totalDays, remainingDays },
      { unitAmount: newAmount, totalDays, remainingDays },
    )

    // Unused credit for old: 1000 * 10 / 30 = 333 (with rounding)
    // Charge for new: 3000 * 10 / 30 = 1000
    // Net: 1000 - 333 = 667
    expect(result.creditAmount).toBe(333n)
    expect(result.chargeAmount).toBe(1000n)
    expect(result.netAmount).toBe(667n)
  })

  it('calculates proration from dates correctly', () => {
    const start = new Date('2026-06-01T00:00:00Z')
    const end = new Date('2026-07-01T00:00:00Z') // 30 days
    const change = new Date('2026-06-16T00:00:00Z') // 15 days elapsed, 15 remaining

    const result = calculateProrationFromDates(
      start,
      end,
      change,
      createMoney(3000n),
      createMoney(6000n),
    )

    expect(result.creditAmount).toBe(1500n)
    expect(result.chargeAmount).toBe(3000n)
    expect(result.netAmount).toBe(1500n)
  })

  it('i6: Property test over random upgrade/downgrade times; lines sum to invoice total to the minor unit', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 100n, max: 100000n }),
        fc.bigInt({ min: 100n, max: 100000n }),
        fc.integer({ min: 1, max: 365 }),
        fc.integer({ min: 0, max: 365 }),
        (oldAmt, newAmt, totalDaysNum, remainingDaysNum) => {
          const totalDays = BigInt(totalDaysNum)
          // ensure remainingDays <= totalDays
          const remainingDays = BigInt(Math.min(remainingDaysNum, totalDaysNum))

          const oldAmount = createMoney(oldAmt)
          const newAmount = createMoney(newAmt)

          const result = calculateProration(
            { unitAmount: oldAmount, totalDays, remainingDays },
            { unitAmount: newAmount, totalDays, remainingDays },
          )

          // Net amount must equal chargeAmount - creditAmount
          expect(result.netAmount).toBe(result.chargeAmount - result.creditAmount)
        },
      ),
      { numRuns: 1000 },
    )
  })
})
