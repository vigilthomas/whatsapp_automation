import { isDay } from '@/lib/dashboard/range'
import { addDays, weekdayOf } from '@/lib/booking/slots'
import { daysBetween } from './board'
import { isAppointmentStatus, patientLabel, type Appointment, type AppointmentStatus } from './model'

/**
 * What the Appointments page is showing — pure. It lives in the URL, so a
 * refresh, the back button or a shared link keeps it, and the dashboard
 * opens the page already filtered:
 *
 *   /appointments?from=&to=&branch=&staff=&service=&source=&status=&q=&view=&id=
 *
 * `id` opens one appointment. Unknown or malformed values are ignored.
 * The period is fetched; everything else filters what was fetched, so the
 * status tabs can count every status at once.
 *
 * The calendar shows one day (`from`), the list any period. A link that
 * spans several days and names no view opens the list.
 */
export interface AppointmentFilters {
  view: 'calendar' | 'list'
  /** Whole calendar days, both included. */
  from: string
  to: string
  branch: string | null
  staff: string | null
  service: string | null
  source: 'whatsapp' | 'manual' | null
  status: AppointmentStatus | null
  q: string
}

export const PERIODS = ['today', 'tomorrow', 'next7', 'week', 'month', 'last30'] as const
export type Period = (typeof PERIODS)[number]
/** What the list opens on: today and the week ahead. */
const DEFAULT_PERIOD: Period = 'next7'
/** Longest period that can be shown. */
export const MAX_DAYS = 366

const monday = (day: string) => addDays(day, -((weekdayOf(day) + 6) % 7))

export function periodDays(p: Period, today: string): { from: string; to: string } {
  switch (p) {
    case 'today':
      return { from: today, to: today }
    case 'tomorrow':
      return { from: addDays(today, 1), to: addDays(today, 1) }
    case 'week':
      return { from: monday(today), to: addDays(monday(today), 6) }
    case 'month': {
      const [y, m] = today.split('-').map(Number)
      return { from: `${today.slice(0, 8)}01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }
    }
    case 'last30':
      return { from: addDays(today, -29), to: today }
    default:
      return { from: today, to: addDays(today, 6) }
  }
}

/** The named period these days are, or null for any others. */
export function periodOf(f: { from: string; to: string }, today: string): Period | null {
  return PERIODS.find((p) => {
    const d = periodDays(p, today)
    return d.from === f.from && d.to === f.to
  }) ?? null
}

/** The days in order and within the limit (the last ones win). */
export function tidyDays(a: string, b: string): { from: string; to: string } {
  const [from, to] = a <= b ? [a, b] : [b, a]
  return { from: daysBetween(from, to) >= MAX_DAYS ? addDays(to, -(MAX_DAYS - 1)) : from, to }
}

export function parseAppointmentFilters(p: URLSearchParams, today: string): AppointmentFilters {
  const from = p.get('from')
  const to = p.get('to')
  const asked = isDay(from) ? tidyDays(from, isDay(to) ? to : from) : null
  const list = p.get('view') === 'list' || (p.get('view') !== 'calendar' && !!asked && asked.from !== asked.to)
  const view = list ? 'list' : 'calendar'
  const days = asked ?? periodDays(list ? DEFAULT_PERIOD : 'today', today)
  const status = p.get('status')
  const source = p.get('source')
  const f: AppointmentFilters = {
    view,
    ...days,
    branch: p.get('branch') || null,
    staff: p.get('staff') || null,
    service: p.get('service') || null,
    source: source === 'whatsapp' || source === 'manual' ? source : null,
    status: isAppointmentStatus(status) ? status : null,
    q: p.get('q') ?? '',
  }
  return list ? f : onDay(f, f.from)
}

export function appointmentQuery(f: AppointmentFilters, today: string, id?: string | null): string {
  const p = new URLSearchParams()
  // The opening period stays out of the URL, so a bookmark moves with the days.
  if (periodOf(f, today) !== (f.view === 'list' ? DEFAULT_PERIOD : 'today')) {
    p.set('from', f.from)
    if (f.to !== f.from) p.set('to', f.to)
  }
  if (f.view === 'list') p.set('view', 'list')
  for (const k of ['branch', 'staff', 'service', 'source', 'status'] as const) if (f[k]) p.set(k, f[k])
  if (f.q.trim()) p.set('q', f.q.trim())
  if (id) p.set('id', id)
  return p.toString()
}

/** The calendar on one day. Cancelled bookings have no place on it. */
export function onDay(f: AppointmentFilters, day: string): AppointmentFilters {
  return { ...f, view: 'calendar', from: day, to: day, status: f.status === 'cancelled' ? null : f.status }
}

/** The period before or after, of the same length. */
export function stepPeriod(f: AppointmentFilters, by: 1 | -1): AppointmentFilters {
  const n = (daysBetween(f.from, f.to) + 1) * by
  return { ...f, from: addDays(f.from, n), to: addDays(f.to, n) }
}

/** How many of the filters that narrow the list are set (not period, status tab or search). */
export const activeFilters = (f: AppointmentFilters) => [f.branch, f.staff, f.service, f.source].filter(Boolean).length

/** Everything but the status, which the tabs need to count first. */
export function matchesFilters(a: Appointment, f: AppointmentFilters): boolean {
  if (f.branch && a.branch_id !== f.branch) return false
  if (f.staff && (f.staff === 'none' ? a.doctor_id !== null : a.doctor_id !== f.staff)) return false
  if (f.service && a.service !== f.service) return false
  if (f.source && (a.source === 'whatsapp') !== (f.source === 'whatsapp')) return false
  const q = f.q.trim().toLowerCase()
  if (!q) return true
  const digits = q.replace(/\D/g, '')
  return (
    patientLabel(a.contact).toLowerCase().includes(q) ||
    a.service.toLowerCase().includes(q) ||
    (a.token ?? '').toLowerCase().includes(q) ||
    (digits.length > 2 && (a.contact?.phone ?? '').replace(/\D/g, '').includes(digits))
  )
}

export function countStatuses(rows: readonly Appointment[]): Record<AppointmentStatus, number> {
  const n: Record<AppointmentStatus, number> = { scheduled: 0, confirmed: 0, completed: 0, cancelled: 0, no_show: 0 }
  for (const a of rows) n[a.status]++
  return n
}

/**
 * The action someone most likely wants next: confirm what's ahead, close
 * what's over. Nothing once it's completed, missed or cancelled.
 */
export function nextStep(a: Pick<Appointment, 'status' | 'ends_at'>, now: Date): 'confirm' | 'complete' | null {
  if (a.status !== 'scheduled' && a.status !== 'confirmed') return null
  if (Date.parse(a.ends_at) <= now.getTime()) return 'complete'
  return a.status === 'scheduled' ? 'confirm' : null
}
