const CALENDAR_DATE = /^(?!0000)\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000
const LAST_DATE_MS = Date.UTC(9999, 11, 31)

/** Whether value is a real date written YYYY-MM-DD, from the year 0001. */
export function isCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE.test(value)) return false
  const time = Date.parse(value)
  // Some engines read 2026-02-30 as 2 March.
  return !Number.isNaN(time) && writeDate(time) === value
}

/** The date dayCount days after a start date, or null past the last one a calendar can write. */
export function dateAfter(startDate: string, dayCount: number): string | null {
  const time = Date.parse(startDate) + dayCount * DAY_MS
  return time > LAST_DATE_MS ? null : writeDate(time)
}

function writeDate(time: number): string {
  return new Date(time).toISOString().slice(0, 'YYYY-MM-DD'.length)
}
