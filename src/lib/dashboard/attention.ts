import type { BoardAppointment } from '@/lib/appointments/board'

/**
 * "Needs doing" on the dashboard — pure.
 *
 *   confirm  booked for the next two days and still unconfirmed
 *   close    over, but never marked completed or no-show; left open, it
 *            is missing from completed, earnings and the no-show rate
 *   chats    unread, and no assistant is going to answer
 */

export const CONFIRM_WITHIN_MS = 48 * 3_600_000
/** How far back to ask about bookings nobody closed. */
export const CLOSE_WITHIN_MS = 7 * 86_400_000

export interface WaitingChat {
  id: string
  name: string
  text: string | null
  at: string | null
  unread: number
}

export function bookingsToDo(
  rows: readonly BoardAppointment[],
  now: Date,
): { confirm: BoardAppointment[]; close: BoardAppointment[] } {
  const t = now.getTime()
  const at = (iso: string) => Date.parse(iso)
  const confirm = rows
    .filter((a) => a.status === 'scheduled' && at(a.starts_at) > t && at(a.starts_at) <= t + CONFIRM_WITHIN_MS)
    .sort((a, b) => at(a.starts_at) - at(b.starts_at))
  const close = rows
    .filter((a) => (a.status === 'scheduled' || a.status === 'confirmed') && at(a.ends_at) <= t && at(a.ends_at) >= t - CLOSE_WITHIN_MS)
    .sort((a, b) => at(b.starts_at) - at(a.starts_at))
  return { confirm, close }
}

/**
 * Whether an unread chat waits for a person: a person has it, or the
 * assistant couldn't answer (it leaves a note and stays quiet). A chat
 * that never had its switch touched follows the account's default, the
 * same rule as `effectiveMode` in lib/ai-chat/model.
 */
export function waitsForPerson(
  chat: { unread_count: number | null; ai_mode: string | null; ai_handoff_summary: string | null },
  assistantAnswersNewChats: boolean,
): boolean {
  if (!chat.unread_count) return false
  if (chat.ai_handoff_summary) return true
  if (chat.ai_mode === 'bot' || chat.ai_mode === 'human') return chat.ai_mode === 'human'
  return !assistantAnswersNewChats
}
