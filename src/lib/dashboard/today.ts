import { appointmentsOn, minuteOfDay, type Board, type BoardAppointment, type Lane } from '@/lib/appointments/board'
import type { ClinicSettings } from '@/lib/clinic/settings'
import { closureOn } from '@/lib/clinic/settings'
import { addDays, localDay } from '@/lib/booking/slots'
import { serviceKey } from './metrics'

/**
 * The dashboard's view of one day — pure, no I/O: the four numbers on top,
 * how free each person still is, and how full the coming two weeks are.
 *
 * No payments exist in this app, so money is always an estimate from
 * service prices (see metrics.ts), never what was collected.
 */

export interface DayNumbers {
  /** Everything but cancelled. */
  booked: number
  completed: number
  /** Still scheduled or confirmed. */
  open: number
  cancelled: number
}

export function dayNumbers(day: string, rows: readonly BoardAppointment[], tz: string): DayNumbers {
  const n: DayNumbers = { booked: 0, completed: 0, open: 0, cancelled: 0 }
  for (const a of rows) {
    if (localDay(new Date(a.starts_at), tz) !== day) continue
    if (a.status === 'cancelled') {
      n.cancelled++
      continue
    }
    n.booked++
    if (a.status === 'completed') n.completed++
    else if (a.status !== 'no_show') n.open++
  }
  return n
}

export interface DayMoney {
  /** Price of the visits marked completed. */
  done: number
  /** Price of every visit that can still happen or did: no-shows and cancellations are out. */
  expected: number
}

/** null when no service has a price: "0" would read as an empty day. */
export function dayMoney(day: string, rows: readonly BoardAppointment[], tz: string, prices: ReadonlyMap<string, number>): DayMoney | null {
  if (![...prices.values()].some((p) => p > 0)) return null
  const m: DayMoney = { done: 0, expected: 0 }
  for (const a of appointmentsOn(day, rows, tz)) {
    if (a.status === 'no_show') continue
    const price = (a.service && prices.get(serviceKey(a.service))) || 0
    m.expected += price
    if (a.status === 'completed') m.done += price
  }
  return m
}

/** Minutes `lane` still has open between `from` and closing time; null when nobody works then. */
export function freeMinutes(lane: Lane, board: Board, from: number): number | null {
  if (!board.open) return null
  const start = Math.max(board.open.open, from)
  const end = board.open.close
  if (start >= end) return null
  // Bookings and leave can overlap each other; count every minute once.
  const busy = [...lane.blocks, ...lane.away]
    .map((b) => ({ start: Math.max(start, b.start), end: Math.min(end, b.end) }))
    .filter((b) => b.end > b.start)
    .sort((a, b) => a.start - b.start)
  let free = 0
  let at = start
  for (const b of busy) {
    if (b.start > at) free += b.start - at
    at = Math.max(at, b.end)
  }
  return free + Math.max(0, end - at)
}

/** A confirmed visit whose time is now. The app has no "in progress" status; this is the clock's word for it. */
export function isUnderWay(a: BoardAppointment, now: Date): boolean {
  const t = now.getTime()
  return a.status === 'confirmed' && Date.parse(a.starts_at) <= t && Date.parse(a.ends_at) > t
}

export interface FullnessDay {
  day: string
  count: number
  closed: boolean
  /** 0 to 1, against the fullest day shown. */
  share: number
}

/** `days` days from `from`, each measured against the fullest of them. */
export function fullness(from: string, days: number, rows: readonly BoardAppointment[], clinic: ClinicSettings, tz: string): FullnessDay[] {
  const counts = new Map<string, number>()
  for (const a of rows) {
    if (a.status === 'cancelled') continue
    const d = localDay(new Date(a.starts_at), tz)
    counts.set(d, (counts.get(d) ?? 0) + 1)
  }
  const list = Array.from({ length: days }, (_, i) => addDays(from, i))
  const most = Math.max(1, ...list.map((d) => counts.get(d) ?? 0))
  return list.map((day) => {
    const count = counts.get(day) ?? 0
    return { day, count, closed: !!closureOn(clinic, day), share: count / most }
  })
}

export type Greeting = 'morning' | 'afternoon' | 'evening'

/** By the business's clock, like every other time on the page. */
export function greetingAt(now: Date, tz: string): Greeting {
  const m = minuteOfDay(now, tz)
  return m < 12 * 60 ? 'morning' : m < 17 * 60 ? 'afternoon' : 'evening'
}
