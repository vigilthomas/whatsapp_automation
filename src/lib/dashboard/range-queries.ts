import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_CONFIG, parseBookingConfig, type DayHours, type Weekday } from '@/lib/booking/settings'
import { serviceKey, type ApptRow } from './metrics'
import type { DateRange } from './range'

/**
 * Dashboard loaders for a chosen date range (and optional branch).
 *
 * All run in the browser on the caller's RLS-scoped client, like the
 * rest of lib/dashboard: migration 058/063 already narrows appointments
 * to the role's data scope (all / branch / own / custom), so these
 * never filter by account or scope themselves. The branch argument only
 * narrows further.
 *
 * PostgREST returns at most 1000 rows per request, so row loaders page
 * (`fetchAll`) up to ROW_CAP — a 12-month range at a busy clinic can
 * pass 1000 bookings. Counts use `head: true` count queries instead.
 */

type DB = SupabaseClient

const PAGE = 1000
/** Safety stop for one range query (20 pages). */
export const ROW_CAP = 20_000

interface Page<T> {
  data: T[] | null
  error: unknown
}

/**
 * Run `page(from, to)` until a short page comes back or ROW_CAP is hit.
 * Range loaders read newest first, so a capped result loses the OLDEST
 * rows (the far end of a long range), never the days people look at.
 */
async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<Page<T>>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < ROW_CAP; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1)
    if (error) throw error
    const rows = data ?? []
    out.push(...rows)
    if (rows.length < PAGE) return out
  }
  console.warn(`[dashboard] stopped at ${ROW_CAP} rows; older rows in the range are not counted`)
  return out
}

const APPT_ROW = 'starts_at, ends_at, status, service, doctor_id, contact_id, source'

export async function loadAppointmentsIn(db: DB, range: DateRange, branch: string | null): Promise<ApptRow[]> {
  return fetchAll<ApptRow>((a, b) => {
    let q = db
      .from('appointments')
      .select(APPT_ROW)
      .gte('starts_at', range.from.toISOString())
      .lt('starts_at', range.to.toISOString())
    if (branch) q = q.eq('branch_id', branch)
    return q.order('starts_at', { ascending: false }).range(a, b) as unknown as PromiseLike<Page<ApptRow>>
  })
}

/** Active services: normalised name → price. */
export async function loadServicePrices(db: DB): Promise<Map<string, number>> {
  const { data, error } = await db.from('services').select('name, price').eq('is_active', true).is('deleted_at', null)
  if (error) throw error
  const m = new Map<string, number>()
  for (const s of (data ?? []) as { name: string; price: number | string | null }[]) {
    m.set(serviceKey(s.name), Number(s.price) || 0)
  }
  return m
}

export interface BookingHours {
  tz: string
  hours: Record<Weekday, DayHours>
}

/** Business timezone and opening hours (booking settings); defaults on any failure. */
export async function loadBookingHours(db: DB): Promise<BookingHours> {
  try {
    const { data, error } = await db.from('booking_settings').select('config').maybeSingle()
    if (error) throw error
    const c = parseBookingConfig((data as { config?: unknown } | null)?.config)
    return { tz: c.timezone, hours: c.hours }
  } catch {
    return { tz: DEFAULT_CONFIG.timezone, hours: DEFAULT_CONFIG.hours }
  }
}

/** Every bookable person's name, former staff included: old bookings still count for them. */
export async function loadStaffNames(db: DB): Promise<Map<string, string>> {
  const { data, error } = await db.from('doctors').select('id, name')
  if (error) throw error
  return new Map(((data ?? []) as { id: string; name: string }[]).map((d) => [d.id, d.name]))
}

/** How many contacts were added in the range. */
export async function countNewContacts(db: DB, range: DateRange): Promise<number> {
  const { count, error } = await db
    .from('contacts')
    .select('id', { count: 'exact', head: true })
    .gte('created_at', range.from.toISOString())
    .lt('created_at', range.to.toISOString())
  if (error) throw error
  return count ?? 0
}
