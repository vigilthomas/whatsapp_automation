import { addDays, localDay, weekdayOf } from '@/lib/booking/slots'
import { bucketFor, type DateRange } from './range'

/**
 * Dashboard metric maths — pure, over the minimal appointment rows the
 * range loaders fetch. No payments exist in this app, so "takings" is an
 * estimate from service prices; booked appointments store the service
 * by NAME (appointments.service), so prices are matched by name.
 */

export interface ApptRow {
  starts_at: string
  ends_at: string
  status: string
  service: string | null
  doctor_id: string | null
  contact_id: string | null
  source?: string | null
}

/** Everything but cancelled: what "bookings" means on the dashboard. */
export const live = (r: ApptRow) => r.status !== 'cancelled'

/** no_show ÷ (completed + no_show), in percent; null when neither happened. */
export function noShowRate(rows: ApptRow[]): number | null {
  let done = 0
  let missed = 0
  for (const r of rows) {
    if (r.status === 'completed') done++
    else if (r.status === 'no_show') missed++
  }
  const total = done + missed
  return total ? Math.round((missed / total) * 100) : null
}

export const serviceKey = (name: string) => name.trim().toLowerCase()

/** Sum of prices of completed bookings; null when no service has a price. */
export function estimatedTakings(rows: ApptRow[], priceByService: Map<string, number>): number | null {
  if (![...priceByService.values()].some((p) => p > 0)) return null
  let sum = 0
  for (const r of rows) {
    if (r.status !== 'completed' || !r.service) continue
    sum += priceByService.get(serviceKey(r.service)) ?? 0
  }
  return Math.round(sum * 100) / 100
}

export function countBy<K extends string>(rows: ApptRow[], key: (r: ApptRow) => K | null): { key: K; count: number }[] {
  const m = new Map<K, number>()
  for (const r of rows) {
    const k = key(r)
    if (k) m.set(k, (m.get(k) ?? 0) + 1)
  }
  return [...m.entries()].map(([k, count]) => ({ key: k, count })).sort((a, b) => b.count - a.count)
}

function bucketStart(day: string, size: 'day' | 'week' | 'month'): string {
  if (size === 'day') return day
  if (size === 'week') return addDays(day, -((weekdayOf(day) + 6) % 7))
  return `${day.slice(0, 8)}01`
}

function nextBucket(key: string, size: 'day' | 'week' | 'month'): string {
  if (size === 'day') return addDays(key, 1)
  if (size === 'week') return addDays(key, 7)
  const [y, m] = key.split('-').map(Number)
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10)
}

/** A weekday helps within one week; past that it repeats, so the month says more. */
function bucketLabel(key: string, size: 'day' | 'week' | 'month', days: number): string {
  const d = new Date(`${key}T00:00:00Z`)
  const opts: Intl.DateTimeFormatOptions =
    size === 'month' ? { month: 'short', year: 'numeric' } : size === 'week' || days > 7 ? { day: 'numeric', month: 'short' } : { weekday: 'short', day: 'numeric' }
  return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: 'UTC' }).format(d)
}

/** The bucket keys of a range, in order, with their labels. */
function bucketKeys(range: DateRange): { key: string; label: string }[] {
  const size = bucketFor(range)
  const out: { key: string; label: string }[] = []
  for (let k = bucketStart(range.fromDay, size); k <= range.toDay; k = nextBucket(k, size)) {
    out.push({ key: k, label: bucketLabel(k, size, range.days) })
  }
  return out
}

/** "YYYY-MM-DDTHH" — the hour an instant falls in, in the business timezone. */
function localHourKey(iso: string, tz: string): string {
  const d = new Date(iso)
  const hour = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(d)
  return `${localDay(d, tz)}T${hour.padStart(2, '0')}`
}

/** The 24 hour keys of a single day, labelled like "9 AM" / "14:00" by locale. */
function hourKeys(day: string): { key: string; label: string }[] {
  const fmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', timeZone: 'UTC' })
  return Array.from({ length: 24 }, (_, h) => {
    const hh = String(h).padStart(2, '0')
    return { key: `${day}T${hh}`, label: fmt.format(new Date(`${day}T${hh}:00:00Z`)) }
  })
}

export interface BookingColumn {
  key: string
  label: string
  whatsapp: number
  desk: number
}

/**
 * Bookings per bucket for the columns chart, split by where they came
 * from. Cancelled ones are left out, so the columns add up to the
 * Bookings number beside them. A single-day range is split by hour.
 */
export function bookingColumns(rows: ApptRow[], range: DateRange): BookingColumn[] {
  const hourly = range.days === 1
  const size = bucketFor(range)
  const cols = new Map(
    (hourly ? hourKeys(range.fromDay) : bucketKeys(range)).map(({ key, label }) => [key, { key, label, whatsapp: 0, desk: 0 }]),
  )
  for (const r of rows) {
    if (!live(r)) continue
    const c = cols.get(hourly ? localHourKey(r.starts_at, range.tz) : bucketStart(localDay(new Date(r.starts_at), range.tz), size))
    if (!c) continue
    if (r.source === 'whatsapp') c.whatsapp++
    else c.desk++
  }
  const out = [...cols.values()]
  if (!hourly) return out
  // A day's empty hours before the first and after the last booking say nothing.
  const used = out.flatMap((c, i) => (c.whatsapp + c.desk ? [i] : []))
  return used.length ? out.slice(used[0], used[used.length - 1] + 1) : []
}
