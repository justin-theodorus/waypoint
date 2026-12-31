const DAY_MS = 24 * 60 * 60 * 1000
// Trip dates belong to no time zone, so they are read and shown in the same one.
const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
const DAY_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const MOMENT_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

/** The dates of a trip, from its first day to its last. */
export function formatDates(startDate: string, dayCount: number): string {
  const first = Date.parse(startDate)
  return DATE_FORMAT.formatRange(first, first + Math.max(dayCount - 1, 0) * DAY_MS)
}

export function formatDate(date: string): string {
  return DATE_FORMAT.format(Date.parse(date))
}

export function formatDay(date: string): string {
  return DAY_FORMAT.format(Date.parse(date))
}

/** A date and time, in the time zone of whoever reads it. */
export function formatMoment(moment: string | number): string {
  return MOMENT_FORMAT.format(new Date(moment))
}
