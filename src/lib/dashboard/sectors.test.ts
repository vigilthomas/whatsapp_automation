import { describe, expect, it } from 'vitest'
import { BRAND_ICONS } from '@/lib/branding-icons'
import { SECTORS } from '@/lib/vocabulary'
import { CARD_IDS, CARDS, cardDef, isScopedCard } from './cards'
import { SECTOR_CARDS, visibleCards } from './sectors'

describe('SECTOR_CARDS', () => {
  it('only names parts that exist, and leaves none out', () => {
    for (const s of SECTORS) expect([...SECTOR_CARDS[s]].sort()).toEqual([...CARD_IDS].sort())
  })
  it('opens on today, then what needs doing', () => {
    for (const s of SECTORS) expect(SECTOR_CARDS[s].slice(0, 2)).toEqual(['upcoming-appointments', 'needs-attention'])
  })
  it('gives every part an icon for Access Control', () => {
    for (const c of CARDS) expect(BRAND_ICONS[c.icon], c.id).toBeTruthy()
  })
})

describe('visibleCards', () => {
  const ids = ['stat-bookings-today', 'metric-new-contacts', 'needs-attention']
  it('drops parts whose module the role cannot read', () => {
    expect(visibleCards(ids, (m) => m !== 'contacts', new Set())).toEqual(['stat-bookings-today', 'needs-attention'])
  })
  it('drops parts switched off for the role', () => {
    expect(visibleCards(ids, () => true, new Set(['stat-bookings-today']))).toEqual(['metric-new-contacts', 'needs-attention'])
  })
  it('shows nothing until permissions have loaded (can() answers yes while loading)', () => {
    expect(visibleCards(ids, () => true, new Set(), false)).toEqual([])
  })
})

describe('isScopedCard', () => {
  it('is true only for booking parts', () => {
    expect(isScopedCard(cardDef('stat-no-show-rate')!)).toBe(true)
    expect(isScopedCard(cardDef('metric-new-contacts')!)).toBe(false)
  })
})

describe('links', () => {
  const q = { fromDay: '2026-11-16', toDay: '2026-11-21', branch: 'b1' }
  it('open Appointments with the same range, branch and status', () => {
    expect(cardDef('stat-bookings-today')!.href!(q)).toBe('/appointments?view=list&from=2026-11-16&to=2026-11-21&branch=b1')
    expect(cardDef('stat-no-show-rate')!.href!({ ...q, branch: null })).toBe(
      '/appointments?view=list&from=2026-11-16&to=2026-11-21&status=no_show',
    )
    expect(cardDef('metric-new-contacts')!.href!(q)).toBe('/contacts')
  })
})
