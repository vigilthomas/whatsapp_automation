import { describe, expect, it } from 'vitest'
import { DEFAULT_CLINIC_SETTINGS, type ClinicSettings } from '@/lib/clinic/settings'
import { buildBoard, daysBetween, minuteOfDay, staffInView, weekStrip, type BoardAppointment, type BoardLeave, type BoardStaff } from './board'

const tz = 'Asia/Kolkata'
const FRIDAY = '2026-12-18'
const SUNDAY = '2026-12-20'

/** A booking at a clock time in Kolkata. */
const appt = (id: string, time: string, minutes: number, over: Partial<BoardAppointment> = {}, day = FRIDAY): BoardAppointment => {
  const starts = new Date(`${day}T${time}:00+05:30`)
  return {
    id,
    starts_at: starts.toISOString(),
    ends_at: new Date(starts.getTime() + minutes * 60_000).toISOString(),
    status: 'confirmed',
    source: 'manual',
    service: 'Cleaning',
    doctor_id: 'd1',
    contact: { id: 'c', name: 'Asha', phone: '1' },
    doctor: { id: 'd1', name: 'Arjun' },
    ...over,
  }
}
const person = (id: string, over: Partial<BoardStaff> = {}): BoardStaff => ({
  id,
  name: id,
  speciality: null,
  user_id: null,
  branch_id: 'b1',
  ...over,
})
const build = (
  appointments: BoardAppointment[],
  over: { day?: string; staff?: BoardStaff[]; leaves?: BoardLeave[]; clinic?: ClinicSettings } = {},
) =>
  buildBoard({ day: FRIDAY, tz, appointments, staff: [person('d1'), person('d2')], leaves: [], clinic: DEFAULT_CLINIC_SETTINGS, ...over })

describe('buildBoard', () => {
  it('gives each person a lane over the opening hours, in business time', () => {
    const b = build([appt('a', '10:30', 45)])
    expect([b.start, b.end, b.open]).toEqual([540, 1080, { open: 540, close: 1080 }])
    expect(b.lanes.map((l) => [l.id, l.blocks.length])).toEqual([
      ['d1', 1],
      ['d2', 0],
    ])
    expect(b.lanes[0].blocks[0]).toMatchObject({ start: 630, end: 675, row: 0 })
  })
  it('stacks overlapping bookings and reuses a row once it is free', () => {
    const [lane] = build([appt('a', '10:00', 60), appt('b', '10:30', 60), appt('c', '11:00', 30)]).lanes
    expect(lane.rows).toBe(2)
    expect(lane.blocks.map((b) => [b.appointment.id, b.row])).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 0],
    ])
  })
  it('leaves cancelled bookings and other days out', () => {
    const b = build([appt('a', '10:00', 30, { status: 'cancelled' }), appt('b', '10:00', 30, {}, '2026-12-19')])
    expect(b.lanes.flatMap((l) => l.blocks)).toEqual([])
  })
  it('widens the hours for a booking outside them', () => {
    const b = build([appt('a', '07:30', 30), appt('b', '18:30', 45)])
    expect([b.start, b.end]).toEqual([420, 1200])
    expect(b.open).toEqual({ open: 540, close: 1080 })
  })
  it('never runs past midnight', () => {
    const b = build([appt('a', '23:30', 90)])
    expect(b.end).toBe(1440)
    expect(b.lanes[0].blocks[0].end).toBe(1440)
  })
  it('adds a lane for someone no longer listed, and one for nobody', () => {
    const b = build([appt('a', '10:00', 30, { doctor_id: 'gone', doctor: { id: 'gone', name: 'Left' } }), appt('b', '11:00', 30, { doctor_id: null, doctor: null })])
    expect(b.lanes.map((l) => [l.id, l.name])).toEqual([
      ['d1', 'd1'],
      ['d2', 'd2'],
      ['gone', 'Left'],
      [null, null],
    ])
  })
  it('says why a day is closed, and still shows what was booked on it', () => {
    expect(build([], { day: SUNDAY })).toMatchObject({ closure: { kind: 'weekly' }, open: null })
    const b = build([appt('a', '10:15', 30, {}, SUNDAY)], { day: SUNDAY })
    expect([b.start, b.end]).toEqual([600, 660])
    expect(b.lanes[0].blocks).toHaveLength(1)
  })
  it('shades leave by its kind, on its days only', () => {
    const leave = (leave_type: BoardLeave['leave_type'], late_minutes: number | null = null): BoardLeave => ({
      doctor_id: 'd1',
      starts_on: FRIDAY,
      ends_on: FRIDAY,
      leave_type,
      late_minutes,
    })
    const away = (l: BoardLeave, day = FRIDAY) => build([], { leaves: [l], day }).lanes[0].away
    expect(away(leave('full'))).toEqual([{ start: 0, end: 1440, type: 'full' }])
    expect(away(leave('half_am'))).toEqual([{ start: 0, end: 810, type: 'half_am' }])
    expect(away(leave('half_pm'))).toEqual([{ start: 810, end: 1440, type: 'half_pm' }])
    expect(away(leave('late', 45))).toEqual([{ start: 0, end: 585, type: 'late' }])
    expect(away(leave('full'), '2026-12-19')).toEqual([])
  })
})

describe('staffInView', () => {
  const staff = [person('mine', { user_id: 'me' }), person('other'), person('far', { branch_id: 'b2' }), person('none', { branch_id: null })]
  const ids = (...a: Parameters<typeof staffInView>) => staffInView(...a).map((s) => s.id)
  it('follows the role: everyone, some branches, or only yourself', () => {
    expect(ids(staff, { kind: 'all' }, null)).toEqual(['mine', 'other', 'far', 'none'])
    expect(ids(staff, { kind: 'branches', ids: ['b2'] }, null)).toEqual(['far'])
    expect(ids(staff, { kind: 'own', userId: 'me' }, null)).toEqual(['mine'])
  })
  it('shows nobody to a branch role with no branch set', () => {
    expect(ids(staff, { kind: 'branches', ids: [] }, null)).toEqual([])
  })
  it('narrows to the chosen branch', () => {
    expect(ids(staff, { kind: 'all' }, 'b1')).toEqual(['mine', 'other'])
  })
})

describe('weekStrip', () => {
  it('counts each day without cancelled bookings and marks closed days', () => {
    const days = weekStrip(
      FRIDAY,
      [appt('a', '10:00', 30), appt('b', '11:00', 30, { status: 'cancelled' }), appt('c', '09:00', 30, {}, '2026-12-19')],
      DEFAULT_CLINIC_SETTINGS,
      tz,
    )
    expect(days).toHaveLength(7)
    expect(days.slice(0, 3)).toEqual([
      { day: FRIDAY, count: 1, closed: false },
      { day: '2026-12-19', count: 1, closed: false },
      { day: SUNDAY, count: 0, closed: true },
    ])
  })
})

describe('dates', () => {
  it('minuteOfDay reads the clock in the business timezone', () => {
    expect(minuteOfDay('2026-12-18T18:30:00Z', tz)).toBe(0)
    expect(minuteOfDay('2026-12-18T04:45:00Z', tz)).toBe(615)
  })
  it('daysBetween crosses months and goes backwards', () => {
    expect(daysBetween('2026-12-30', '2027-01-02')).toBe(3)
    expect(daysBetween('2026-12-18', '2026-12-11')).toBe(-7)
  })
})
