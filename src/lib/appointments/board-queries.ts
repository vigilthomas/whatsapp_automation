import type { SupabaseClient } from '@supabase/supabase-js'
import { leavesOfDoctors, type LeaveRow } from '@/lib/booking/availability'
import { resolveScope } from '@/lib/auth/data-scope'
import { parseClinicSettings, type ClinicSettings } from '@/lib/clinic/settings'
import { staffInView, type BoardLeave, type BoardStaff } from './board'

/**
 * What the Appointments calendar needs besides the bookings: people,
 * leave and opening hours. Read in the browser on the caller's RLS-scoped
 * client.
 */

type DB = SupabaseClient

/** Everyone who can be booked; `staffInView` narrows them to the viewer. */
export async function loadBoardStaff(db: DB): Promise<BoardStaff[]> {
  const { data, error } = await db
    .from('doctors')
    .select('id, name, speciality, user_id, branch_id')
    .eq('is_active', true)
    .is('deleted_at', null)
    .order('name', { ascending: true })
  if (error) throw error
  return (data ?? []) as BoardStaff[]
}

/** Leave touching the days `fromDay`..`toDay`. */
export async function loadBoardLeaves(db: DB, fromDay: string, toDay: string, staff: readonly BoardStaff[]): Promise<BoardLeave[]> {
  const query = (cols: string) =>
    db
      .from('user_leaves')
      .select(cols)
      .eq('is_active', true)
      .is('deleted_at', null)
      .lte('starts_on', toDay)
      .gte('ends_on', fromDay)
  // doctor_id arrives with migration 074; before that, only people with a login have leave.
  let res = await query('user_id, doctor_id, starts_on, ends_on, leave_type, late_minutes')
  if (res.error) res = await query('user_id, starts_on, ends_on, leave_type, late_minutes')
  if (res.error) throw res.error
  return leavesOfDoctors((res.data ?? []) as unknown as LeaveRow[], staff)
}

/** Opening hours, holidays and closed dates (Settings → Clinic); no row yet = the defaults. */
export async function loadClinicSettings(db: DB): Promise<ClinicSettings> {
  const { data, error } = await db.from('clinic_settings').select('config').maybeSingle()
  if (error) throw error
  return parseClinicSettings((data as { config?: unknown } | null)?.config)
}

/** The people whose lanes the viewer may see, their leave, and the opening hours. */
export async function loadBoardPeople(
  db: DB,
  viewer: { userId: string; scope: Parameters<typeof resolveScope>[0] },
  fromDay: string,
  toDay: string,
): Promise<{ staff: BoardStaff[]; clinic: ClinicSettings; leaves: BoardLeave[] }> {
  const [staff, clinic, me] = await Promise.all([
    loadBoardStaff(db),
    loadClinicSettings(db),
    db.from('profiles').select('branch_id').eq('user_id', viewer.userId).maybeSingle(),
  ])
  const scope = resolveScope(viewer.scope, {
    userId: viewer.userId,
    branchId: (me.data as { branch_id?: string | null } | null)?.branch_id ?? null,
  })
  return { staff: staffInView(staff, scope, null), clinic, leaves: await loadBoardLeaves(db, fromDay, toDay, staff) }
}
