// ============================================================
// Who can be booked at all, from the Master lists. Pure, no I/O.
//
// Shared by everything that books on WhatsApp (the AI assistant, its
// tappable steps and the booking assistant) through `loadDeps`.
// ============================================================

import { WEEKDAYS } from "@/lib/clinic/settings";
import type { BookingDeps } from "./engine";
import type { BookingConfig } from "./settings";

export interface BranchState {
  id: string;
  is_active: boolean | null;
  deleted_at: string | null;
}

/** People whose branch is switched off (or deleted) can't be booked; those without a branch can. */
export function atOpenBranches<T extends { branch_id?: string | null }>(people: readonly T[], branches: readonly BranchState[]): T[] {
  const closed = new Set(branches.filter((b) => b.is_active === false || b.deleted_at).map((b) => b.id));
  return people.filter((p) => !p.branch_id || !closed.has(p.branch_id));
}

/** `config` with no day open. */
export function closedEveryDay(config: BookingConfig): BookingConfig {
  const hours = { ...config.hours };
  for (const w of WEEKDAYS) hours[w] = { ...hours[w], open: false };
  return { ...config, hours };
}

export interface LeaveRow {
  user_id: string | null;
  /** Migration 074: someone without a login. */
  doctor_id?: string | null;
  starts_on: string;
  ends_on: string;
  leave_type?: string | null;
  late_minutes?: number | null;
}

type Leave = NonNullable<BookingDeps["leaves"]>[number];

/** Leaves of bookable people: given to them directly, or to the login behind them. */
export function leavesOfDoctors(rows: readonly LeaveRow[], doctors: readonly { id: string; user_id?: string | null }[]): Leave[] {
  const ids = new Set(doctors.map((d) => d.id));
  const ofUser = new Map(doctors.filter((d) => d.user_id).map((d) => [d.user_id as string, d.id]));
  return rows.flatMap((l) => {
    const doctor = l.doctor_id ?? (l.user_id ? ofUser.get(l.user_id) : undefined);
    if (!doctor || !ids.has(doctor)) return [];
    return [
      {
        doctor_id: doctor,
        starts_on: String(l.starts_on),
        ends_on: String(l.ends_on),
        leave_type: (l.leave_type ?? "full") as Leave["leave_type"],
        late_minutes: l.late_minutes ?? null,
      },
    ];
  });
}
