import { describe, expect, it } from 'vitest'
import { bookingColumns, countBy, estimatedTakings, noShowRate, type ApptRow } from './metrics'
import { resolveRange } from './range'

const row = (over: Partial<ApptRow>): ApptRow => ({
  starts_at: '2026-11-16T09:00:00Z',
  ends_at: '2026-11-16T09:30:00Z',
  status: 'completed',
  service: null,
  doctor_id: null,
  contact_id: null,
  ...over,
})

describe('noShowRate', () => {
  it('is no_show over completed + no_show', () => {
    const rows = [
      ...Array.from({ length: 3 }, () => row({ status: 'completed' })),
      row({ status: 'no_show' }),
      row({ status: 'cancelled' }),
      row({ status: 'cancelled' }),
    ]
    expect(noShowRate(rows)).toBe(25)
  })
  it('is null with nothing finished', () => {
    expect(noShowRate([row({ status: 'cancelled' })])).toBeNull()
  })
})

describe('estimatedTakings', () => {
  const prices = new Map([['haircut', 500]])
  it('sums completed bookings by service name, case- and space-insensitive', () => {
    const rows = [
      row({ service: 'Haircut' }),
      row({ service: 'haircut ' }),
      row({ service: 'Haircut', status: 'cancelled' }),
      row({ service: 'Unknown' }),
    ]
    expect(estimatedTakings(rows, prices)).toBe(1000)
  })
  it('is null when no service has a price', () => {
    expect(estimatedTakings([row({ service: 'Haircut' })], new Map([['haircut', 0]]))).toBeNull()
  })
})

describe('countBy', () => {
  it('counts per key, descending, skipping nulls', () => {
    const rows = [row({ doctor_id: 'd1' }), row({ doctor_id: 'd2' }), row({ doctor_id: 'd2' }), row({ doctor_id: null })]
    expect(countBy(rows, (r) => r.doctor_id)).toEqual([
      { key: 'd2', count: 2 },
      { key: 'd1', count: 1 },
    ])
  })
})

describe('bookingColumns', () => {
  const now = new Date('2026-11-21T10:00:00Z')
  const counts = (cols: { key: string; whatsapp: number; desk: number }[]) => cols.map((c) => [c.key, c.whatsapp, c.desk])

  it('splits bookings by source per day, zeros included, without cancelled ones', () => {
    const r = resolveRange('custom', now, 'UTC', { from: '2026-11-16', to: '2026-11-18' })
    const cols = bookingColumns(
      [
        row({ starts_at: '2026-11-16T09:00:00Z', status: 'confirmed', source: 'whatsapp' }),
        row({ starts_at: '2026-11-16T10:00:00Z', status: 'completed', source: 'manual' }),
        row({ starts_at: '2026-11-18T10:00:00Z', status: 'no_show' }),
        row({ starts_at: '2026-11-18T11:00:00Z', status: 'cancelled', source: 'whatsapp' }),
      ],
      r,
    )
    expect(counts(cols)).toEqual([
      ['2026-11-16', 1, 1],
      ['2026-11-17', 0, 0],
      ['2026-11-18', 0, 1],
    ])
  })
  it('uses Monday weeks for ranges over 31 days', () => {
    const r = resolveRange('custom', now, 'UTC', { from: '2026-09-23', to: '2026-11-21' })
    const cols = bookingColumns([row({ starts_at: '2026-11-18T10:00:00Z' })], r)
    expect(cols[0].key).toBe('2026-09-21')
    expect(cols.every((c) => new Date(`${c.key}T00:00:00Z`).getUTCDay() === 1)).toBe(true)
    expect(cols[cols.length - 1]).toMatchObject({ key: '2026-11-16', desk: 1 })
  })
  it('puts a booking on its day in the business timezone', () => {
    const r = resolveRange('custom', now, 'Asia/Kolkata', { from: '2026-11-16', to: '2026-11-17' })
    // 01:30 on the 17th in Kolkata
    expect(bookingColumns([row({ starts_at: '2026-11-16T20:00:00Z' })], r).map((c) => c.desk)).toEqual([0, 1])
  })
  it('shows a single day by hour, from the first booking to the last', () => {
    const r = resolveRange('today', now, 'Asia/Kolkata')
    const cols = bookingColumns(
      [
        row({ starts_at: '2026-11-21T04:00:00Z' }), // 09:30 IST
        row({ starts_at: '2026-11-21T04:20:00Z', source: 'whatsapp' }), // 09:50 IST
        row({ starts_at: '2026-11-21T06:30:00Z' }), // 12:00 IST
      ],
      r,
    )
    expect(counts(cols)).toEqual([
      ['2026-11-21T09', 1, 1],
      ['2026-11-21T10', 0, 0],
      ['2026-11-21T11', 0, 0],
      ['2026-11-21T12', 0, 1],
    ])
    expect(bookingColumns([], r)).toEqual([])
  })
})
