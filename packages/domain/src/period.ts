import { timestampToDate, utcDate } from './clock'

export type Interval = 'month' | 'year'

export interface BillingPeriod {
  start: Date
  end: Date
}

function getDaysInMonth(year: number, month: number): number {
  return utcDate(year, month, 0).getUTCDate()
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      hour12: false,
    })
    formatterCache.set(timeZone, formatter)
  }
  return formatter
}

function parseLocalDateTime(date: Date, timeZone: string): { year: number, month: number, day: number, hour: number, minute: number, second: number } {
  const formatter = getFormatter(timeZone)
  const parts = formatter.formatToParts(date)
  const map: Record<string, string> = {}
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = p.value
    }
  }
  let hour = Number.parseInt(map.hour || '0', 10)
  if (hour === 24)
    hour = 0

  return {
    year: Number.parseInt(map.year || '1970', 10),
    month: Number.parseInt(map.month || '1', 10),
    day: Number.parseInt(map.day || '1', 10),
    hour,
    minute: Number.parseInt(map.minute || '0', 10),
    second: Number.parseInt(map.second || '0', 10),
  }
}

function localToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  timeZone: string,
): Date {
  let utcMs = Date.UTC(year, month - 1, day, hour, minute, second)
  let date = timestampToDate(utcMs)

  for (let i = 0; i < 2; i++) {
    const local = parseLocalDateTime(date, timeZone)
    const desiredLocalMs = Date.UTC(year, month - 1, day, hour, minute, second)
    const actualLocalMs = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second)
    const diff = desiredLocalMs - actualLocalMs
    if (diff === 0)
      break
    utcMs += diff
    date = timestampToDate(utcMs)
  }

  return date
}

export function addInterval(
  anchorDate: Date,
  timeZone: string,
  periodsToAdd: number,
  interval: Interval = 'month',
): Date {
  const local = parseLocalDateTime(anchorDate, timeZone)
  let targetYear = local.year
  let targetMonth = local.month
  const anchorDay = local.day

  if (interval === 'month') {
    const totalMonths = (targetYear * 12) + (targetMonth - 1) + periodsToAdd
    targetYear = Math.floor(totalMonths / 12)
    targetMonth = (totalMonths % 12) + 1
  }
  else if (interval === 'year') {
    targetYear += periodsToAdd
  }

  const maxDays = getDaysInMonth(targetYear, targetMonth)
  const targetDay = Math.min(anchorDay, maxDays)

  return localToUtc(
    targetYear,
    targetMonth,
    targetDay,
    local.hour,
    local.minute,
    local.second,
    timeZone,
  )
}

export function calculatePeriod(
  startDate: Date,
  timeZone: string,
  periodIndex: number,
  interval: Interval = 'month',
): BillingPeriod {
  const start = addInterval(startDate, timeZone, periodIndex, interval)
  const end = addInterval(startDate, timeZone, periodIndex + 1, interval)
  return { start, end }
}
