import type { AppointmentSource, AppointmentStatus } from '@/lib/appointments/model'
import type { ResolvedScope } from '@/lib/auth/data-scope'
import type { leavesOfDoctors } from '@/lib/booking/availability'
import { addDays, localDay, weekdayOf } from '@/lib/booking/slots'
import { closureOn, hoursOn, minutesOf, type ClinicSettings, type DayClosure } from '@/lib/clinic/settings'

/**
 * The dashboard's day board: one lane per person across the opening
 * hours, with bookings as blocks and leave shaded. Pure, no I/O.
 *
 * Every position is minutes from midnight in the BUSINESS timezone, like
 * the rest of the dashboard (range.ts). Cancelled bookings are left out:
 * their time is free again, and free time is what the board is for.
 */

export interface BoardAppointment {
  id: string
  starts_at: string
  ends_at: string
  status: AppointmentStatus
  source: AppointmentSource | null
  service: string | null
  doctor_id: string | null
  contact: { id: string; name: string | null; phone: string } | null
  doctor: { id: string; name: string } | null
}

export interface BoardStaff {
  id: string
  name: string
  speciality: string | null
  user_id: string | null
  branch_id: string | null
}

export type BoardLeave = ReturnType<typeof leavesOfDoctors>[number]

export interface Block {
  appointment: BoardAppointment
  start: number
  end: number
  /** Overlapping bookings stack: 0 is the top row of the lane. */
  row: number
}

export interface Away {
  start: number
  end: number
  type: 'full' | 'half_am' | 'half_pm' | 'late'
}

export interface Lane {
  /** null = bookings with nobody chosen. */
  id: string | null
  name: string | null
  speciality: string | null
  blocks: Block[]
  rows: number
  away: Away[]
}

export interface Board {
  /** The visible hours, whole hours, in minutes from midnight. */
  start: number
  end: number
  /** Opening hours of the day; null when closed. */
  open: { open: number; close: number } | null
  closure: DayClosure | null
  lanes: Lane[]
}

const DAY = 24 * 60

/** Minutes from midnight of an instant in `tz`. */
export function minuteOfDay(at: string | Date, tz: string): number {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(
    new Date(at),
  )
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0)
  return n('hour') * 60 + n('minute')
}

/** People whose lane the viewer may see: their data scope, then the chosen branch. */
export function staffInView(staff: readonly BoardStaff[], scope: ResolvedScope, branch: string | null): BoardStaff[] {
  return staff.filter((s) => {
    if (branch && s.branch_id !== branch) return false
    if (scope.kind === 'own') return s.user_id === scope.userId
    if (scope.kind === 'branches') return !!s.branch_id && scope.ids.includes(s.branch_id)
    return true
  })
}

/** Leave on `day` as minutes; the same rule the booking engine uses to hide times. */
function awayOn(day: string, leaves: readonly BoardLeave[], clinic: ClinicSettings): Map<string, Away[]> {
  const h = clinic.hours[weekdayOf(day)]
  const open = minutesOf(h.start)
  const mid = Math.round((open + minutesOf(h.end)) / 2)
  const out = new Map<string, Away[]>()
  for (const l of leaves) {
    if (day < l.starts_on || day > l.ends_on) continue
    const type = l.leave_type ?? 'full'
    const away: Away =
      type === 'half_am'
        ? { start: 0, end: mid, type }
        : type === 'half_pm'
          ? { start: mid, end: DAY, type }
          : type === 'late'
            ? { start: 0, end: open + (l.late_minutes ?? 0), type }
            : { start: 0, end: DAY, type: 'full' }
    out.set(l.doctor_id, [...(out.get(l.doctor_id) ?? []), away])
  }
  return out
}

/** Give each block the first row that's free at its start. */
function stack(blocks: Omit<Block, 'row'>[]): { blocks: Block[]; rows: number } {
  const ends: number[] = []
  const out = [...blocks]
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .map((b) => {
      let row = ends.findIndex((end) => end <= b.start)
      if (row < 0) row = ends.length
      ends[row] = b.end
      return { ...b, row }
    })
  return { blocks: out, rows: Math.max(1, ends.length) }
}

export function appointmentsOn(day: string, appointments: readonly BoardAppointment[], tz: string): BoardAppointment[] {
  return appointments
    .filter((a) => a.status !== 'cancelled' && localDay(new Date(a.starts_at), tz) === day)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))
}

export function buildBoard({
  day,
  tz,
  appointments,
  staff,
  leaves,
  clinic,
}: {
  day: string
  tz: string
  appointments: readonly BoardAppointment[]
  staff: readonly BoardStaff[]
  leaves: readonly BoardLeave[]
  clinic: ClinicSettings
}): Board {
  const today = appointmentsOn(day, appointments, tz)
  const away = awayOn(day, leaves, clinic)

  const byPerson = new Map<string | null, Omit<Block, 'row'>[]>()
  for (const a of today) {
    const start = minuteOfDay(a.starts_at, tz)
    const minutes = Math.max(5, Math.round((Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60_000))
    const list = byPerson.get(a.doctor_id) ?? []
    list.push({ appointment: a, start, end: Math.min(DAY, start + minutes) })
    byPerson.set(a.doctor_id, list)
  }

  const lane = (id: string | null, name: string | null, speciality: string | null): Lane => ({
    id,
    name,
    speciality,
    ...stack(byPerson.get(id) ?? []),
    away: (id && away.get(id)) || [],
  })
  const lanes = staff.map((s) => lane(s.id, s.name, s.speciality))
  // Someone booked today who isn't in the list any more (left, or moved
  // branch) still needs a lane, and so do bookings with nobody chosen.
  const listed = new Set(staff.map((s) => s.id))
  for (const id of byPerson.keys()) {
    if (id && !listed.has(id)) lanes.push(lane(id, today.find((a) => a.doctor_id === id)?.doctor?.name ?? null, null))
  }
  if (byPerson.has(null)) lanes.push(lane(null, null, null))

  // Opening hours, widened so a booking outside them is never cut off.
  const open = hoursOn(clinic, day)
  const all = [...byPerson.values()].flat()
  const usual = clinic.hours[weekdayOf(day)]
  const from = Math.min(open?.open ?? (all.length ? DAY : minutesOf(usual.start)), ...all.map((b) => b.start))
  const to = Math.max(open?.close ?? (all.length ? 0 : minutesOf(usual.end)), ...all.map((b) => b.end))
  return {
    start: Math.floor(from / 60) * 60,
    end: Math.ceil(to / 60) * 60,
    open,
    closure: closureOn(clinic, day),
    lanes,
  }
}

export interface StripDay {
  day: string
  count: number
  closed: boolean
}

/** The seven days from `from`, with how many bookings each has. */
export function weekStrip(from: string, appointments: readonly BoardAppointment[], clinic: ClinicSettings, tz: string): StripDay[] {
  const counts = new Map<string, number>()
  for (const a of appointments) {
    if (a.status === 'cancelled') continue
    const d = localDay(new Date(a.starts_at), tz)
    counts.set(d, (counts.get(d) ?? 0) + 1)
  }
  return Array.from({ length: 7 }, (_, i) => {
    const day = addDays(from, i)
    return { day, count: counts.get(day) ?? 0, closed: !!closureOn(clinic, day) }
  })
}

/** Clock time of an instant in the business timezone, as the viewer's locale writes it. */
export function formatClock(at: string | Date, tz: string): string {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz }).format(new Date(at))
}

/** A calendar day written for people, e.g. "Friday 18 December". */
export function formatDay(day: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(undefined, { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
}

/** Whole days from calendar day `a` to `b`; negative when `b` is earlier. */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)
}
