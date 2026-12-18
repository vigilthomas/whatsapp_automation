import { describe, expect, it } from 'vitest'
import { bookingsToDo, waitsForPerson } from './attention'
import type { BoardAppointment } from '@/lib/appointments/board'

const now = new Date('2026-12-18T06:00:00Z')
const H = 3_600_000

/** A half-hour booking starting `hours` from now. */
const at = (id: string, hours: number, status: BoardAppointment['status']): BoardAppointment => ({
  id,
  starts_at: new Date(now.getTime() + hours * H).toISOString(),
  ends_at: new Date(now.getTime() + hours * H + H / 2).toISOString(),
  status,
  source: 'manual',
  service: null,
  doctor_id: null,
  contact: null,
  doctor: null,
})

describe('bookingsToDo', () => {
  it('asks to confirm unconfirmed bookings of the next 48 hours, soonest first', () => {
    const { confirm } = bookingsToDo(
      [at('late', 47, 'scheduled'), at('soon', 1, 'scheduled'), at('far', 49, 'scheduled'), at('done', 2, 'confirmed')],
      now,
    )
    expect(confirm.map((a) => a.id)).toEqual(['soon', 'late'])
  })
  it('asks about bookings that are over but still open, newest first', () => {
    const { close } = bookingsToDo(
      [at('old', -30, 'confirmed'), at('recent', -2, 'scheduled'), at('done', -3, 'completed'), at('ancient', -24 * 8, 'confirmed')],
      now,
    )
    expect(close.map((a) => a.id)).toEqual(['recent', 'old'])
  })
  it('leaves a booking that is happening right now alone', () => {
    expect(bookingsToDo([at('now', -0.25, 'scheduled')], now)).toEqual({ confirm: [], close: [] })
  })
})

describe('waitsForPerson', () => {
  const chat = (ai_mode: string | null, ai_handoff_summary: string | null = null, unread_count = 1) => ({ ai_mode, ai_handoff_summary, unread_count })
  it('needs something unread', () => {
    expect(waitsForPerson(chat('human', 'x', 0), true)).toBe(false)
  })
  it('is true when a person has the chat or the assistant could not answer', () => {
    expect(waitsForPerson(chat('human'), true)).toBe(true)
    expect(waitsForPerson(chat('bot', 'AI unavailable'), true)).toBe(true)
    expect(waitsForPerson(chat('bot'), false)).toBe(false)
  })
  it('follows the account default when the chat has no switch of its own', () => {
    expect(waitsForPerson(chat(null), true)).toBe(false)
    expect(waitsForPerson(chat(null), false)).toBe(true)
  })
})
