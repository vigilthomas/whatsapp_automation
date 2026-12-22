/**
 * Dashboard parts — the catalogue: ids, icons, the module whose Read
 * permission each needs, and where a click takes you. Pure, no React,
 * no I/O.
 *
 * Which parts a dashboard shows comes from the business type
 * (lib/dashboard/sectors.ts), the viewer's module permissions, and the
 * role's switches in Access Control (designations.dashboard_cards,
 * migration 069). Where they sit is fixed by the page itself.
 *
 * Ids are stored in those switches. `upcoming-appointments` is everything
 * about today now (numbers, lanes, schedule, two weeks, who's next): it
 * kept the old id so a role that had it switched off still doesn't see
 * who's next. Money in any of those also needs `stat-takings`.
 */
import type { ModuleId } from "@/lib/auth/module-access";

export interface CardDef {
  id: string;
  /** Lucide key from branding-icon-keys. */
  icon: string;
  /** The module whose Read permission the part needs; none = everyone. */
  module?: ModuleId;
  /** Where clicking it goes, with the dashboard's range and branch. */
  href?: (q: CardLinkQuery) => string;
}

export interface CardLinkQuery {
  fromDay: string;
  toDay: string;
  branch: string | null;
}

/** The Appointments list filtered to the dashboard's range (+ branch, + status). */
const appts = (status?: string) => (q: CardLinkQuery) => {
  const p = new URLSearchParams({ view: "list", from: q.fromDay, to: q.toDay });
  if (q.branch) p.set("branch", q.branch);
  if (status) p.set("status", status);
  return `/appointments?${p.toString()}`;
};

export const CARDS: readonly CardDef[] = [
  { id: "upcoming-appointments", icon: "calendar-days", module: "appointments" },
  // Bookings and chats; each half checks its own module (attention-list.tsx).
  { id: "needs-attention", icon: "clock" },
  { id: "stat-bookings-today", icon: "calendar-check", module: "appointments", href: appts() },
  { id: "stat-completed", icon: "badge-check", module: "appointments", href: appts("completed") },
  { id: "stat-takings", icon: "wallet", module: "appointments", href: appts("completed") },
  { id: "stat-no-show-rate", icon: "user", module: "appointments", href: appts("no_show") },
  { id: "metric-new-contacts", icon: "user-plus", module: "contacts", href: () => "/contacts" },
  { id: "bookings-line", icon: "bar-chart-3", module: "appointments" },
  { id: "top-services", icon: "star", module: "appointments" },
  { id: "staff-bookings", icon: "users", module: "appointments" },
];

export const CARD_IDS = CARDS.map((c) => c.id);
const BY_ID = new Map(CARDS.map((c) => [c.id, c]));
export const cardDef = (id: string): CardDef | undefined => BY_ID.get(id);

/**
 * Whether the role's data scope narrows this part. Only appointments
 * (and leave) carry a scope (permissions.ts `scopesFor`); contacts are
 * whole-business numbers, and the dashboard says so on them.
 */
export function isScopedCard(def: CardDef): boolean {
  return def.module === "appointments";
}

/**
 * app_branding.dashboard (064). No longer read — the column stays so old
 * rows load; the type is kept for Branding's row shape.
 */
export interface CardText {
  title?: string;
  icon?: string;
}
export interface DashboardSettings {
  template?: string;
  cards?: Record<string, CardText>;
}
