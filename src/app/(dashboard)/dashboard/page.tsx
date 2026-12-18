"use client"

import { Suspense, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Plus } from 'lucide-react'

import { useAuth } from '@/hooks/use-auth'
import { useBranding } from '@/hooks/use-branding'
import { patientLabel } from '@/lib/appointments/model'
import { scopeOf } from '@/lib/auth/permissions'
import { addDays, localDay } from '@/lib/booking/slots'
import { bookingsToDo } from '@/lib/dashboard/attention'
import { formatClock, formatDay, type BoardAppointment } from '@/lib/appointments/board'
import {
  countToday,
  loadNextAppointment,
  loadOpenBookings,
  loadWaitingChats,
} from '@/lib/dashboard/today-queries'
import { branchChoices, clampBranch, filtersToQuery, parseFilters, type BranchOption, type DashboardFilters } from '@/lib/dashboard/filters'
import { resolveRange } from '@/lib/dashboard/range'
import { loadBookingHours } from '@/lib/dashboard/range-queries'
import { SECTOR_CARDS, visibleCards } from '@/lib/dashboard/sectors'
import { createClient } from '@/lib/supabase/client'
import { defaultSector, isSector, parseVocabulary } from '@/lib/vocabulary'

import { AttentionList } from '@/components/dashboard/attention-list'
import { NUMBER_IDS, Numbers, RangePicker } from '@/components/dashboard/numbers'
import { Skeleton } from '@/components/dashboard/skeleton'
import { useLive, useLoad } from '@/hooks/use-live'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'

/**
 * Dashboard — today in a line, then cards: the graph, the numbers and
 * rankings, with what needs action beside them. The day itself is the
 * calendar on the Appointments page.
 *
 * Which parts show = the business type's list (lib/dashboard/sectors.ts)
 * ∩ modules the viewer can read ∩ parts not switched off for their role
 * in Access Control → Dashboard. Whose bookings they are is the role's
 * data scope, applied by RLS. The branch and the period live in the URL.
 */
export default function DashboardPage() {
  // useSearchParams() needs a Suspense boundary for the static build.
  return (
    <Suspense fallback={null}>
      <Dashboard />
    </Suspense>
  )
}

function Dashboard() {
  const t = useTranslations('Dashboard')
  const { user, profileLoading, can, permissions, dashboardDisabled } = useAuth()
  const { branding } = useBranding()
  const pathname = usePathname()
  const params = useSearchParams()
  const db = useMemo(() => createClient(), [])
  const { now, refresh } = useLive()

  const sector = useMemo(() => {
    const s = parseVocabulary(branding.vocabulary).sector
    return isSector(s) ? s : defaultSector()
  }, [branding.vocabulary])

  // Business timezone; falls back to the default by itself, never fails.
  const tz = useLoad('hours', 0, () => loadBookingHours(db)).data?.tz ?? null

  // Branches the viewer's booking scope allows, and their own branch.
  const [branches, setBranches] = useState<BranchOption[]>([])
  const [myBranch, setMyBranch] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void db
      .from('branches')
      .select('id, name')
      .eq('is_active', true)
      .is('deleted_at', null)
      .order('name')
      .then(({ data }) => live && setBranches((data ?? []) as BranchOption[]))
    if (user?.id) {
      void db
        .from('profiles')
        .select('branch_id')
        .eq('user_id', user.id)
        .maybeSingle()
        .then(({ data }) => live && setMyBranch((data as { branch_id?: string | null } | null)?.branch_id ?? null))
    }
    return () => {
      live = false
    }
  }, [db, user?.id])

  const scope = scopeOf(permissions, 'appointments')
  // Until the profile (and so the scope) is known, offer no branches at all.
  const choices = useMemo(
    () => (profileLoading ? { options: [], showAll: false, hidden: true } : branchChoices(scope, myBranch, branches)),
    [profileLoading, scope, myBranch, branches],
  )

  const filters = useMemo(() => parseFilters(new URLSearchParams(params.toString())), [params])
  const branch = clampBranch(filters, choices.options)
  // Today in the business timezone; part of the memo key below so the
  // range rolls over at the business's midnight (useLive re-renders).
  const today = tz ? localDay(now, tz) : ''
  const range = useMemo(
    () => (tz ? resolveRange(filters.preset, new Date(), tz, { from: filters.from, to: filters.to }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `today` stands in for "now"
    [tz, filters.preset, filters.from, filters.to, today],
  )
  const setFilters = (f: DashboardFilters) => {
    const q = filtersToQuery(f)
    // A no-op replace still hands out a new searchParams object; never loop on it.
    if (q === filtersToQuery({ ...filters, branch })) return
    // Shallow: Next syncs useSearchParams with history.replaceState, so
    // no server round trip is needed to change a client-side filter.
    window.history.replaceState(null, '', q ? `${pathname}?${q}` : pathname)
  }

  const visible = useMemo(
    () => visibleCards(SECTOR_CARDS[sector], (m) => can(m, 'read'), dashboardDisabled, !profileLoading),
    [sector, can, dashboardDisabled, profileLoading],
  )
  const ready = !!tz && !profileLoading
  const showToday = visible.includes('upcoming-appointments')
  const todoBookings = visible.includes('needs-attention') && can('appointments', 'read')
  const todoChats = visible.includes('needs-attention') && can('inbox', 'read')
  const showTodo = todoBookings || todoChats
  const numbers = visible.filter((id) => NUMBER_IDS.includes(id))

  const at = `${tz}|${branch ?? ''}`

  const headline = useLoad(ready && showToday ? `headline ${today}|${at}` : null, now, async () => {
    const [count, next] = await Promise.all([countToday(db, today, tz!, branch), loadNextAppointment(db, now, branch)])
    return { count, next }
  })
  const open = useLoad(ready && todoBookings ? `to do ${at}` : null, now, () => loadOpenBookings(db, now, branch))
  const chats = useLoad(ready && todoChats ? 'waiting chats' : null, now, () => loadWaitingChats(db))

  /** "Next: Vigil, 5:00 pm with Dr. Arjun." */
  const nextUp = (a: BoardAppointment) => {
    const d = localDay(new Date(a.starts_at), tz!)
    const who = a.doctor ? 'With' : ''
    const values = { patient: patientLabel(a.contact), time: formatClock(a.starts_at, tz!), name: a.doctor?.name ?? '' }
    if (d === today) return t(`headline.nextToday${who}`, values)
    const on = d === addDays(today, 1) ? t('headline.tomorrow') : formatDay(d, { weekday: 'long', day: 'numeric', month: 'long' })
    return t(`headline.nextOn${who}`, { ...values, day: on })
  }
  const onlyPart = scope.type === 'own' ? t('headline.onlyYours') : scope.type === 'branch' ? t('headline.onlyYourBranch') : null

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          {today ? (
            <h1 className="text-[28px] leading-9 font-semibold tracking-[-0.02em] text-foreground">
              {formatDay(today, { weekday: 'long', day: 'numeric', month: 'long' })}
            </h1>
          ) : (
            <Skeleton className="h-9 w-64" />
          )}
          {showToday ? (
            <p className="mt-1 min-h-6 text-[15px] leading-6 text-muted-foreground">
              {headline.data
                ? [
                    t('headline.today', { count: headline.data.count }),
                    headline.data.next ? nextUp(headline.data.next) : t('headline.noneNext'),
                    onlyPart,
                  ]
                    .filter(Boolean)
                    .join(' ')
                : null}
            </p>
          ) : null}
        </div>
        <div className="flex w-full flex-wrap items-center gap-2.5 sm:w-auto">
          {!choices.hidden ? (
            <NativeSelect
              aria-label={t('filters.branch')}
              value={branch ?? ''}
              onChange={(e) => setFilters({ ...filters, branch: e.target.value || null })}
              className="h-[42px] min-w-0 flex-1 text-[13.5px] sm:min-w-[170px]"
            >
              {choices.showAll ? <option value="">{t('filters.allBranches')}</option> : null}
              {choices.options.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
          {range && numbers.length ? (
            <RangePicker filters={{ ...filters, branch }} range={range} today={today} onChange={setFilters} />
          ) : null}
          {can('appointments', 'write') && !profileLoading ? (
            <Button size="lg" render={<Link href="/appointments?new=1" />}>
              <Plus className="size-4" strokeWidth={2.2} />
              {t('addBooking')}
            </Button>
          ) : null}
        </div>
      </header>

      {!ready || !range ? (
        <Skeleton className="h-[420px] w-full rounded-2xl" />
      ) : !showToday && !showTodo && !numbers.length ? (
        <p className="rounded-2xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">{t('empty')}</p>
      ) : (
        <Numbers
          cards={numbers}
          range={range}
          branch={branch}
          now={now}
          narrowed={!!branch || scope.type !== 'all'}
          aside={
            showTodo ? (
              <AttentionList
                bookings={!todoBookings ? undefined : open.data ? bookingsToDo(open.data, now) : open.failed ? 'failed' : null}
                chats={!todoChats ? undefined : (chats.data ?? (chats.failed ? 'failed' : null))}
                now={now}
                tz={range.tz}
                canEdit={can('appointments', 'edit')}
                onChanged={refresh}
              />
            ) : null
          }
        />
      )}
    </div>
  )
}
