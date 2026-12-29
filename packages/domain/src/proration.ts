import type { Money } from './money'
import { multiplyByFraction, subtract } from './money'

export interface ProrationItem {
  unitAmount: Money
  totalDays: bigint
  remainingDays: bigint
}

export interface ProrationResult {
  creditAmount: Money
  chargeAmount: Money
  netAmount: Money
}

/**
 * Calculate proration for a plan change or cancellation mid-cycle.
 * Uses days granularity (decision 0004) and half-up rounding per line (decision 0001).
 */
export function calculateProration(
  oldItem: ProrationItem,
  newItem: ProrationItem,
): ProrationResult {
  const creditAmount = multiplyByFraction(oldItem.unitAmount, oldItem.remainingDays, oldItem.totalDays)
  const chargeAmount = multiplyByFraction(newItem.unitAmount, newItem.remainingDays, newItem.totalDays)
  const netAmount = subtract(chargeAmount, creditAmount)

  return {
    creditAmount,
    chargeAmount,
    netAmount,
  }
}

/**
 * Calculate proration given period dates and change date.
 */
export function calculateProrationFromDates(
  periodStart: Date,
  periodEnd: Date,
  changeDate: Date,
  oldUnitAmount: Money,
  newUnitAmount: Money,
): ProrationResult {
  const msPerDay = 1000 * 60 * 60 * 24
  const totalDays = BigInt(Math.round((periodEnd.getTime() - periodStart.getTime()) / msPerDay))
  const remainingDays = BigInt(Math.round((periodEnd.getTime() - changeDate.getTime()) / msPerDay))

  // Ensure remainingDays is bounded between 0 and totalDays
  const clampedRemainingDays = remainingDays < 0n
    ? 0n
    : remainingDays > totalDays
      ? totalDays
      : remainingDays

  return calculateProration(
    { unitAmount: oldUnitAmount, totalDays, remainingDays: clampedRemainingDays },
    { unitAmount: newUnitAmount, totalDays, remainingDays: clampedRemainingDays },
  )
}
