import type { SupabaseClient } from '@supabase/supabase-js'
import { addDays, zonedInstant } from '@/lib/booking/slots'
import { CLOSE_WITHIN_MS, CONFIRM_WITHIN_MS, waitsForPerson, type WaitingChat } from './attention'
import type { BoardAppointment } from '@/lib/appointments/board'

/**
 * Loaders for the dashboard's summary of today and its to-do list.
 * They run in the browser on the caller's RLS-scoped client, like
 * range-queries.ts, so the role's data scope is already applied.
 */

type DB = SupabaseClient

const SELECT =
  'id, starts_at, ends_at, status, source, service, doctor_id, contact:contacts(id, name, phone), doctor:doctors(id, name)'

/** PostgREST answers with at most this many rows. */
const PAGE = 1000

/** Every booking of the `days` days from `fromDay`, cancelled ones too, in order. */
export async function loadBookingsFrom(db: DB, fromDay: string, days: number, tz: string, branch: string | null): Promise<BoardAppointment[]> {
  const out: BoardAppointment[] = []
  for (let at = 0; ; at += PAGE) {
    let q = db
      .from('appointments')
      .select(SELECT)
      .gte('starts_at', zonedInstant(fromDay, 0, tz).toISOString())
      .lt('starts_at', zonedInstant(addDays(fromDay, days), 0, tz).toISOString())
    if (branch) q = q.eq('branch_id', branch)
    // `id` breaks ties, so no booking is skipped or repeated between pages.
    const { data, error } = await q.order('starts_at', { ascending: true }).order('id', { ascending: true }).range(at, at + PAGE - 1)
    if (error) throw error
    const rows = (data ?? []) as unknown as BoardAppointment[]
    out.push(...rows)
    if (rows.length < PAGE) return out
  }
}

/** The first booking still to come, however far ahead. */
export async function loadNextAppointment(db: DB, now: Date, branch: string | null): Promise<BoardAppointment | null> {
  let q = db
    .from('appointments')
    .select(SELECT)
    .in('status', ['scheduled', 'confirmed'])
    .gt('starts_at', now.toISOString())
  if (branch) q = q.eq('branch_id', branch)
  const { data, error } = await q.order('starts_at', { ascending: true }).limit(1)
  if (error) throw error
  return ((data ?? [])[0] as unknown as BoardAppointment | undefined) ?? null
}

/** Open bookings around now, for `bookingsToDo`. */
export async function loadOpenBookings(db: DB, now: Date, branch: string | null): Promise<BoardAppointment[]> {
  let q = db
    .from('appointments')
    .select(SELECT)
    .in('status', ['scheduled', 'confirmed'])
    .gte('ends_at', new Date(now.getTime() - CLOSE_WITHIN_MS).toISOString())
    .lte('starts_at', new Date(now.getTime() + CONFIRM_WITHIN_MS).toISOString())
  if (branch) q = q.eq('branch_id', branch)
  const { data, error } = await q.order('starts_at', { ascending: true })
  if (error) throw error
  return (data ?? []) as unknown as BoardAppointment[]
}

/** Unread chats no assistant is going to answer, longest waiting first. */
export async function loadWaitingChats(db: DB): Promise<WaitingChat[]> {
  type Row = {
    id: string
    unread_count: number | null
    ai_mode: string | null
    ai_handoff_summary: string | null
    last_message_text: string | null
    last_message_at: string | null
    contact: { name: string | null; phone: string } | null
  }
  const [chats, assistant] = await Promise.all([
    db
      .from('conversations')
      .select('id, unread_count, ai_mode, ai_handoff_summary, last_message_text, last_message_at, contact:contacts(name, phone)')
      .gt('unread_count', 0)
      .neq('status', 'closed')
      .order('last_message_at', { ascending: true })
      .limit(200),
    db.from('ai_configs').select('is_active, auto_reply_enabled').maybeSingle(),
  ])
  if (chats.error) throw chats.error
  if (assistant.error) throw assistant.error
  const cfg = assistant.data as { is_active: boolean | null; auto_reply_enabled: boolean | null } | null
  const answers = !!cfg?.is_active && !!cfg.auto_reply_enabled
  return ((chats.data ?? []) as unknown as Row[])
    .filter((c) => waitsForPerson(c, answers))
    .map((c) => ({
      id: c.id,
      name: c.contact?.name?.trim() || c.contact?.phone || '',
      text: c.last_message_text,
      at: c.last_message_at,
      unread: c.unread_count ?? 0,
    }))
}
