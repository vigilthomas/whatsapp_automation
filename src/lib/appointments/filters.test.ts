import { describe, expect, it } from 'vitest'
import {
  appointmentQuery,
  countStatuses,
  matchesFilters,
  nextStep,
  onDay,
  parseAppointmentFilters,
  periodDays,
  periodOf,
  stepPeriod,
  tidyDays,
} from './filters'
import type { Appointment } from './model'

const TODAY = '2026-12-18' // a Friday
const parse = (q: string) => parseAppointmentFilters(new URLSearchParams(q), TODAY)

const appt = (over: Partial<Appointment> = {}): Appointment => ({
  id: 'a',
  branch_id: 'b1',
  doctor_id: 'd1',
  contact_id: 'c1',
  service: 'Root canal',
  starts_at: '2026-12-18T05:00:00Z',
  ends_at: '2026-12-18T05:30:00Z',
  status: 'scheduled',
  source: 'manual',
  notes: null,
  created_at: '',
  updated_at: '',
  contact: { id: 'c1', name: 'Asha Menon', phone: '+91 98470 12345' },
  doctor: null,
  branch: null,
  ...over,
})

describe('periods', () => {
  it('turns a name into days', () => {
    expect(periodDays('today', TODAY)).toEqual({ from: TODAY, to: TODAY })
    expect(periodDays('tomorrow', TODAY)).toEqual({ from: '2026-12-19', to: '2026-12-19' })
    expect(periodDays('next7', TODAY)).toEqual({ from: TODAY, to: '2026-12-24' })
    expect(periodDays('week', TODAY)).toEqual({ from: '2026-12-14', to: '2026-12-20' })
    expect(periodDays('week', '2026-12-20')).toEqual({ from: '2026-12-14', to: '2026-12-20' })
    expect(periodDays('month', '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(periodDays('last30', TODAY)).toEqual({ from: '2026-11-19', to: TODAY })
  })
  it('recognises a named period, and only that', () => {
    expect(periodOf({ from: TODAY, to: TODAY }, TODAY)).toBe('today')
    expect(periodOf({ from: '2026-12-01', to: '2026-12-02' }, TODAY)).toBeNull()
  })
  it('steps by its own length', () => {
    expect(stepPeriod(parse('from=2026-12-18&to=2026-12-20'), 1)).toMatchObject({ from: '2026-12-21', to: '2026-12-23' })
    expect(stepPeriod(parse('from=2026-12-18'), -1)).toMatchObject({ from: '2026-12-17', to: '2026-12-17' })
  })
  it('puts days in order and keeps them within a year', () => {
    expect(tidyDays('2026-12-20', '2026-12-18')).toEqual({ from: '2026-12-18', to: '2026-12-20' })
    expect(tidyDays('2020-01-01', '2026-12-18').from).toBe('2025-12-18')
  })
})

describe('the URL', () => {
  it('the list opens on the next seven days with nothing filtered', () => {
    expect(parse('view=list')).toEqual({
      view: 'list',
      from: TODAY,
      to: '2026-12-24',
      branch: null,
      staff: null,
      service: null,
      source: null,
      status: null,
      q: '',
    })
    expect(appointmentQuery(parse('view=list'), TODAY)).toBe('view=list')
  })
  it('keeps the exact range the dashboard links to', () => {
    expect(parse('from=2026-11-19&to=2026-12-18&branch=b1&status=no_show')).toMatchObject({
      view: 'list',
      from: '2026-11-19',
      to: TODAY,
      branch: 'b1',
      status: 'no_show',
    })
  })
  it('round-trips', () => {
    for (const q of ['from=2026-12-01&to=2026-12-03&staff=none&service=Root+canal&source=whatsapp&q=asha', 'view=list&status=confirmed', 'from=2026-12-21&status=confirmed']) {
      expect(parse(appointmentQuery(parse(q), TODAY))).toEqual(parse(q))
    }
    expect(appointmentQuery(parse(''), TODAY, 'x1')).toBe('id=x1')
  })
  it('ignores junk', () => {
    expect(parse('from=nope&status=bogus&source=ai&view=year')).toEqual(parse(''))
  })
  it('opens the calendar on today, or on the one day asked for', () => {
    expect(parse('')).toMatchObject({ view: 'calendar', from: TODAY, to: TODAY })
    expect(appointmentQuery(parse(''), TODAY)).toBe('')
    expect(parse('from=2026-12-21&to=2026-12-21')).toMatchObject({ view: 'calendar', from: '2026-12-21' })
    expect(parse('view=calendar&from=2026-12-21&to=2026-12-25')).toMatchObject({ view: 'calendar', to: '2026-12-21' })
  })
  it('drops the cancelled tab on the calendar, which leaves them out', () => {
    expect(onDay(parse('view=list&status=cancelled'), TODAY).status).toBeNull()
    expect(onDay(parse('view=list&status=confirmed'), TODAY).status).toBe('confirmed')
  })
})

describe('matchesFilters', () => {
  const ok = (q: string, a = appt()) => matchesFilters(a, parse(q))
  it('filters by branch, staff, service and source', () => {
    expect([ok('branch=b1'), ok('branch=b2'), ok('staff=d1'), ok('staff=d2')]).toEqual([true, false, true, false])
    expect([ok('service=Root+canal'), ok('service=Cleaning'), ok('source=manual'), ok('source=whatsapp')]).toEqual([true, false, true, false])
  })
  it('finds bookings with nobody chosen', () => {
    expect([ok('staff=none'), ok('staff=none', appt({ doctor_id: null }))]).toEqual([false, true])
  })
  it('searches name, service and phone in any format', () => {
    expect([ok('q=asha'), ok('q=canal'), ok('q=98470+123'), ok('q=9847012345'), ok('q=zzz')]).toEqual([true, true, true, true, false])
  })
  it('does not treat a stray digit as a phone number', () => {
    expect(ok('q=room+4')).toBe(false)
  })
  it('leaves the status to the tabs', () => {
    expect(ok('status=completed')).toBe(true)
    expect(countStatuses([appt(), appt(), appt({ status: 'no_show' })])).toEqual({ scheduled: 2, confirmed: 0, completed: 0, cancelled: 0, no_show: 1 })
  })
})

describe('nextStep', () => {
  const before = new Date('2026-12-18T04:00:00Z')
  const after = new Date('2026-12-18T06:00:00Z')
  it('confirms what is ahead and closes what is over', () => {
    expect(nextStep(appt(), before)).toBe('confirm')
    expect(nextStep(appt({ status: 'confirmed' }), before)).toBeNull()
    expect(nextStep(appt({ status: 'confirmed' }), after)).toBe('complete')
    expect(nextStep(appt(), after)).toBe('complete')
  })
  it('has nothing to add once it is settled', () => {
    for (const status of ['completed', 'cancelled', 'no_show'] as const) expect(nextStep(appt({ status }), after)).toBeNull()
  })
})
