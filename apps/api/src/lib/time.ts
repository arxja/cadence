import { timestampToDate } from '@cadence/domain'

export function parseIsoDate(value: string): Date {
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) {
    throw new TypeError(`Invalid ISO timestamp: ${value}`)
  }
  return timestampToDate(ms)
}
