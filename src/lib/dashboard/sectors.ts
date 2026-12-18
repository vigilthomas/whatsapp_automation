import type { ModuleId } from '@/lib/auth/module-access'
import type { Sector } from '@/lib/vocabulary'
import { cardDef } from './cards'

/**
 * One dashboard per business type (Settings → Business type,
 * app_branding.vocabulary.sector), in reading order: today in a
 * line, what needs doing, then the numbers. Every type shows the same parts;
 * the wording follows the type through the vocabulary ([[Customers]],
 * [[Staff]]…).
 */
const DEFAULT_CARDS = [
  'upcoming-appointments',
  'needs-attention',
  'stat-bookings-today',
  'stat-completed',
  'stat-takings',
  'stat-no-show-rate',
  'metric-new-contacts',
  'bookings-line',
  'top-services',
  'staff-bookings',
] as const

export const SECTOR_CARDS: Record<Sector, readonly string[]> = {
  clinic: DEFAULT_CARDS,
  salon: DEFAULT_CARDS,
  agency: DEFAULT_CARDS,
  general: DEFAULT_CARDS,
}

/** In the sector's list, readable by the role, and not switched off for it. */
export function visibleCards(
  ids: readonly string[],
  can: (m: ModuleId) => boolean,
  disabled: ReadonlySet<string>,
  /**
   * False while the profile is loading: `can()` answers yes to reads then
   * (so pages don't flash "no access"), and chats and contacts are only
   * gated here, not by RLS, so nothing may render or load until it's known.
   */
  ready = true,
): string[] {
  if (!ready) return []
  return ids.filter((id) => {
    if (disabled.has(id)) return false
    const m = cardDef(id)?.module
    return !m || can(m)
  })
}
