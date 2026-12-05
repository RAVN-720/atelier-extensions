/** Views have no activation context, so days and clock times follow the browser's time zone,
 * which on the desktop is the host's. `timeZone` pins it (tests). */
const DAY = 86_400_000
const formats = new Map<string, Intl.DateTimeFormat>()
const dayFormat = (timeZone?: string) => {
  const key = timeZone ?? ''
  let format = formats.get(key)
  if (!format) { format = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }); formats.set(key, format) }
  return format
}

/** Calendar date (YYYY-MM-DD) of an instant. */
export const localDate = (at: number, timeZone?: string) => dayFormat(timeZone).format(at)

/** A calendar date `days` later (or earlier). */
export const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
