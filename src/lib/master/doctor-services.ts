/**
 * Master → Doctor services: one tick list per doctor over the
 * `doctor_services` rows (one per doctor + service). Pure.
 *
 * Unticking switches a row off rather than deleting it: booking ignores
 * both, and the doctor's own time is still there if it's ticked again.
 */

export interface ServiceLink {
  id: string;
  doctor_id: string;
  service_id: string;
  /** The doctor's own time; null = the service's default. */
  duration_min: number | null;
  notes: string | null;
  is_active: boolean;
}

/** What's filled in for a ticked service. */
export interface ServicePick {
  minutes: number | null;
  notes: string;
}
export type ServicePicks = Record<string, ServicePick>;

/** The shortest and longest time the database takes (057). */
export const MIN_MINUTES = 5;
export const MAX_MINUTES = 720;

export const validMinutes = (m: number | null) => m === null || (m >= MIN_MINUTES && m <= MAX_MINUTES);

/** A link's values as a pick; used for ticked rows and for ticking one again. */
export const pickOf = (link: ServiceLink | undefined): ServicePick => ({
  minutes: link?.duration_min || null,
  notes: link?.notes ?? "",
});

export function picksOf(links: readonly ServiceLink[], doctorId: string): ServicePicks {
  return Object.fromEntries(links.filter((l) => l.doctor_id === doctorId && l.is_active).map((l) => [l.service_id, pickOf(l)]));
}

export interface ServiceChanges {
  add: { service_id: string; duration_min: number | null }[];
  update: { id: string; values: Partial<Pick<ServiceLink, "duration_min" | "notes" | "is_active">> }[];
  /** Service ids switched on / off for this doctor. */
  added: string[];
  removed: string[];
}

/** What has to be saved to get from the stored links to the ticks. */
export function planChanges(links: readonly ServiceLink[], doctorId: string, picks: ServicePicks): ServiceChanges {
  const plan: ServiceChanges = { add: [], update: [], added: [], removed: [] };
  const own = new Map(links.filter((l) => l.doctor_id === doctorId).map((l) => [l.service_id, l]));
  for (const [serviceId, pick] of Object.entries(picks)) {
    const link = own.get(serviceId);
    if (!link) {
      plan.add.push({ service_id: serviceId, duration_min: pick.minutes });
      plan.added.push(serviceId);
      continue;
    }
    const values: ServiceChanges["update"][number]["values"] = {};
    if (!link.is_active) {
      values.is_active = true;
      plan.added.push(serviceId);
    }
    if ((link.duration_min || null) !== pick.minutes) values.duration_min = pick.minutes;
    if ((link.notes ?? "") !== pick.notes.trim()) values.notes = pick.notes.trim() || null;
    if (Object.keys(values).length) plan.update.push({ id: link.id, values });
  }
  for (const link of own.values()) {
    if (!link.is_active || picks[link.service_id]) continue;
    plan.update.push({ id: link.id, values: { is_active: false } });
    plan.removed.push(link.service_id);
  }
  return plan;
}

/**
 * Of the services taken off this doctor, the ones nobody else is ticked
 * for. Booking treats those as open to every doctor (booking/engine.ts),
 * the opposite of what unticking looks like, so the form says so.
 */
export function leftWithNobody(links: readonly ServiceLink[], doctorId: string, removed: readonly string[]): string[] {
  return removed.filter((id) => !links.some((l) => l.service_id === id && l.is_active && l.doctor_id !== doctorId));
}
