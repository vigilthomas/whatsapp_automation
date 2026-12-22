import { describe, expect, it } from 'vitest'
import type { Board, BoardAppointment, Lane } from '@/lib/appointments/board'
import { parseClinicSettings } from '@/lib/clinic/settings'
import { dayMoney, dayNumbers, freeMinutes, fullness, greetingAt, isUnderWay } from './today'

const TZ = 'Asia/Kolkata'
const DAY = '2026-12-22'
/** `hhmm` is the time in India. */
const appt = (hhmm: string, status: BoardAppointment['status'], over: Partial<BoardAppointment> = {}): BoardAppointment => {
  const start = new Date(`${DAY}T${hhmm}:00+05:30`)
  return {
    id: `${hhmm}-${status}`,
    starts_at: start.toISOString(),
    ends_at: new Date(start.getTime() + 30 * 60_000).toISOString(),
    status,
    source: 'manual',
    service: 'Cleaning',
    doctor_id: 'd1',
    contact: null,
    doctor: null,
    ...over,
  }
}
const at = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+05:30`)

describe('dayNumbers', () => {
  it('counts one day in the business timezone', () => {
    const rows = [
      appt('00:15', 'confirmed'), // still the 21st in UTC
      appt('10:00', 'completed'),
      appt('11:00', 'scheduled'),
      appt('12:00', 'no_show'),
      appt('13:00', 'cancelled'),
    ]
    expect(dayNumbers(DAY, rows, TZ)).toEqual({ booked: 4, completed: 1, open: 2, cancelled: 1 })
    expect(dayNumbers('2026-12-21', rows, TZ).booked).toBe(0)
  })
})

describe('dayMoney', () => {
  const prices = new Map([['cleaning', 500]])
  it('expects open and completed visits, not no-shows or cancelled ones', () => {
    const rows = [appt('10:00', 'completed'), appt('11:00', 'confirmed'), appt('12:00', 'no_show'), appt('13:00', 'cancelled')]
    expect(dayMoney(DAY, rows, TZ, prices)).toEqual({ done: 500, expected: 1000 })
  })
  it('is null when no service has a price', () => {
    expect(dayMoney(DAY, [appt('10:00', 'completed')], TZ, new Map([['cleaning', 0]]))).toBeNull()
  })
})

describe('freeMinutes', () => {
  const board = { start: 540, end: 1020, open: { open: 540, close: 1020 }, closure: null, lanes: [] } as Board
  const lane = (blocks: [number, number][], away: [number, number][] = []) =>
    ({
      blocks: blocks.map(([start, end]) => ({ start, end, row: 0 })),
      away: away.map(([start, end]) => ({ start, end, type: 'half_pm' })),
    }) as unknown as Lane
  it('counts overlapping bookings and leave once', () => {
    expect(freeMinutes(lane([[600, 660], [630, 690]], [[900, 1440]]), board, 0)).toBe(480 - 90 - 120)
  })
  it('counts from now on, and has nothing to say after closing or on a closed day', () => {
    expect(freeMinutes(lane([[600, 660]]), board, 960)).toBe(60)
    expect(freeMinutes(lane([]), board, 1020)).toBeNull()
    expect(freeMinutes(lane([]), { ...board, open: null }, 0)).toBeNull()
  })
})

describe('isUnderWay', () => {
  const rows = [appt('11:00', 'confirmed'), appt('11:00', 'scheduled')]
  it('is a confirmed visit whose time is now', () => {
    expect(isUnderWay(rows[0], at('11:10'))).toBe(true)
    expect(isUnderWay(rows[0], at('11:30'))).toBe(false)
    expect(isUnderWay(rows[1], at('11:10'))).toBe(false)
  })
})

describe('fullness', () => {
  it('measures each day against the fullest', () => {
    const tomorrow = { starts_at: '2026-12-23T05:00:00Z', ends_at: '2026-12-23T05:30:00Z' }
    const rows = [appt('10:00', 'confirmed'), appt('11:00', 'confirmed'), appt('12:00', 'confirmed', tomorrow)]
    const days = fullness(DAY, 14, rows, parseClinicSettings(undefined), TZ)
    expect(days).toHaveLength(14)
    expect(days.slice(0, 3).map((d) => d.share)).toEqual([1, 0.5, 0])
  })
})

describe('greetingAt', () => {
  it("goes by the business's clock", () => {
    expect(greetingAt(at('09:00'), TZ)).toBe('morning')
    expect(greetingAt(at('12:00'), TZ)).toBe('afternoon')
    expect(greetingAt(at('17:00'), TZ)).toBe('evening')
  })
})
