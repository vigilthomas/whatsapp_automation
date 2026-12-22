"use client"

import { Suspense, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Plus } from 'lucide-react'

import { useAuth } from '@/hooks/use-auth'
import { useBranding } from '@/hooks/use-branding'
import { buildBoard, formatDay } from '@/lib/appointments/board'
import { loadBoardPeople } from '@/lib/appointments/board-queries'
import { scopeOf } from '@/lib/auth/permissions'
import { addDays, localDay } from '@/lib/booking/slots'
import { cn } from '@/lib/utils'
import { formatCurrency } from '@/lib/currency'
import { bookingsToDo } from '@/lib/dashboard/attention'
import {
  loadBookingsFrom,
  loadNextAppointment,
  loadOpenBookings,
  loadWaitingChats,
} from '@/lib/dashboard/today-queries'
import { branchChoices, clampBranch, filtersToQuery, parseFilters, type BranchOption, type DashboardFilters } from '@/lib/dashboard/filters'
import { resolveRange } from '@/lib/dashboard/range'
import { loadBookingHours, loadServicePrices } from '@/lib/dashboard/range-queries'
import { SECTOR_CARDS, visibleCards } from '@/lib/dashboard/sectors'
import { dayMoney, dayNumbers, fullness, greetingAt } from '@/lib/dashboard/today'
import { createClient } from '@/lib/supabase/client'
import { defaultSector, isSector, parseVocabulary } from '@/lib/vocabulary'

import { AttentionList } from '@/components/dashboard/attention-list'
import { NUMBER_IDS, Numbers, RangePicker } from '@/components/dashboard/numbers'
import { RightNow } from '@/components/dashboard/right-now'
import { Skeleton } from '@/components/dashboard/skeleton'
import { DayLanes, DaySchedule, DayStats, TwoWeeks } from '@/components/dashboard/today'
import { useLive, useLoad } from '@/hooks/use-live'
import { Button } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'

/**
 * Dashboard — today first: its numbers, who's busy, the schedule and the
 * next two weeks, with the "Right now" panel beside them. Under
 * that, the graph, numbers and rankings over a chosen period. Working on
 * a day (moving, filtering, other days) is the Appointments page's job.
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

/** How far the "next two weeks" look, today included. */
const DAYS = 14

function Dashboard() {
  const t = useTranslations('Dashboard')
  const { user, profile, profileLoading, can, permissions, dashboardDisabled, defaultCurrency } = useAuth()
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

  const next = useLoad(ready && showToday ? `next ${at}` : null, now, () => loadNextAppointment(db, now, branch))
  const bookings = useLoad(ready && showToday ? `two weeks ${today}|${at}` : null, now, () => loadBookingsFrom(db, today, DAYS, tz!, branch))
  const people = useLoad(ready && showToday ? `people ${today}` : null, now, () =>
    loadBoardPeople(db, { userId: user?.id ?? '', scope }, today, today),
  )
  const showMoney = showToday && visible.includes('stat-takings')
  const prices = useLoad(ready && showMoney ? 'prices today' : null, now, () => loadServicePrices(db))
  const open = useLoad(ready && todoBookings ? `to do ${at}` : null, now, () => loadOpenBookings(db, now, branch))
  const chats = useLoad(ready && todoChats ? 'waiting chats' : null, now, () => loadWaitingChats(db))

  const board = useMemo(
    () =>
      bookings.data && people.data && tz
        ? buildBoard({
            day: today,
            tz,
            appointments: bookings.data,
            ...people.data,
            staff: people.data.staff.filter((p) => !branch || p.branch_id === branch),
          })
        : null,
    [bookings.data, people.data, tz, today, branch],
  )
  const money = showMoney && bookings.data && prices.data && tz ? dayMoney(today, bookings.data, tz, prices.data) : undefined
  const formatMoney = (n: number) => formatCurrency(n, defaultCurrency)
  const todo = open.data ? bookingsToDo(open.data, now) : null
  // Bookings to confirm live in the "Right now" panel; the list keeps the rest.
  const panel = showToday || todoBookings
  const firstName = profile?.full_name?.trim().split(/\s+/)[0]
  const greeting = tz ? greetingAt(now, tz) : null
  const onlyPart = scope.type === 'own' ? t('headline.onlyYours') : scope.type === 'branch' ? t('headline.onlyYourBranch') : null

  const todayRows = tz ? (bookings.data ?? []).filter((a) => localDay(new Date(a.starts_at), tz) === today) : []
  // Beside a long schedule the list fills the space next to it; under a
  // short one it would leave a hole there, so it goes across the page.
  const busyDay = todayRows.length >= 5
  const attention =
    showTodo && tz ? (
      <AttentionList
        bookings={!todoBookings ? undefined : todo ? { ...todo, confirm: [] } : open.failed ? 'failed' : null}
        chats={!todoChats ? undefined : (chats.data ?? (chats.failed ? 'failed' : null))}
        now={now}
        tz={tz}
        canEdit={can('appointments', 'edit')}
        onChanged={refresh}
      />
    ) : null

  return (
    // On a wide screen the panel runs to the edges of the page, so the page
    // takes back the shell's padding (dashboard-shell.tsx: 26px 28px 32px).
    // Not at the top when the account notice is above it.
    <div
      className={cn(
        'grid grid-cols-1 gap-[18px]',
        ready &&
          panel &&
          'xl:-mr-7 xl:-mb-8 xl:min-h-[calc(100dvh-60px)] xl:grid-cols-[minmax(0,1fr)_auto] xl:grid-rows-[auto_1fr] xl:gap-x-7 xl:first:-mt-[26px]',
      )}
    >
      <header className={cn('flex flex-wrap items-end justify-between gap-x-6 gap-y-4', ready && panel && 'xl:col-start-1 xl:pt-[26px]')}>
        <div className="min-w-0">
          {greeting && !profileLoading ? (
            <>
              <h1 className="text-2xl leading-tight font-bold tracking-[-0.025em] break-words text-foreground sm:text-[27px]">
                {firstName ? t(`greeting.${greeting}`, { name: firstName }) : t(`greeting.${greeting}NoName`)}
              </h1>
              <p className="mt-1 text-[15px] text-foreground">{formatDay(today, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
              {onlyPart && showToday ? <p className="mt-0.5 text-sm text-muted-foreground">{onlyPart}</p> : null}
            </>
          ) : (
            <Skeleton className="h-14 w-64" />
          )}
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
          {can('appointments', 'write') && !profileLoading ? (
            <Button size="lg" render={<Link href="/appointments?new=1" />}>
              <Plus className="size-4" strokeWidth={2.2} />
              {t('addBooking')}
            </Button>
          ) : null}
        </div>
      </header>

      {ready && panel ? (
        <RightNow
          className="rounded-xl xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:rounded-none"
          next={!showToday ? undefined : next.data ? next.data : next.failed ? 'failed' : bookings.data || bookings.failed ? null : 'loading'}
          confirm={!todoBookings ? undefined : (todo?.confirm ?? (open.failed ? 'failed' : 'loading'))}
          money={money}
          now={now}
          tz={tz}
          canEdit={can('appointments', 'edit')}
          onChanged={refresh}
          formatMoney={formatMoney}
        />
      ) : null}

      <div className={cn('flex min-w-0 flex-col gap-[18px]', ready && panel && 'xl:col-start-1 xl:pb-8')}>
        {!ready || !range ? (
          <Skeleton className="h-[420px] w-full rounded-xl" />
        ) : !showToday && !showTodo && !numbers.length ? (
          <p className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <>
            {!showToday ? null : bookings.data ? (
              <DayStats
                numbers={dayNumbers(today, bookings.data, tz)}
                money={money}
                shows={{ booked: visible.includes('stat-bookings-today'), completed: visible.includes('stat-completed'), money: showMoney }}
                formatMoney={formatMoney}
              />
            ) : bookings.failed ? (
              <p role="status" className="rounded-xl border border-border bg-card px-5 py-4 text-sm text-muted-foreground">
                {t('day.loadFailed')}
              </p>
            ) : (
              <Skeleton className="h-28 w-full rounded-xl" />
            )}

            {showToday && !(bookings.failed && !bookings.data) ? (
              board ? (
                <DayLanes board={board} day={today} now={now} tz={tz} />
              ) : people.failed ? null : (
                <Skeleton className="hidden h-60 w-full rounded-xl md:block" />
              )
            ) : null}

            <div className={cn('grid min-w-0 items-start gap-[18px]', showToday && 'lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]')}>
              {showToday && bookings.data ? <DaySchedule rows={todayRows} day={today} now={now} tz={tz} /> : null}
              <div className="grid min-w-0 gap-[18px]">
                {showToday && bookings.data && people.data ? (
                  <TwoWeeks days={fullness(today, DAYS, bookings.data, people.data.clinic, tz)} today={today} />
                ) : null}
                {busyDay ? attention : null}
              </div>
            </div>
            {busyDay ? null : attention}

            {numbers.length ? (
              <section aria-labelledby="period-title" className="mt-3 flex flex-col gap-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 id="period-title" className="text-xl font-bold tracking-[-0.02em] text-foreground">
                    {t('period')}
                  </h2>
                  <RangePicker filters={{ ...filters, branch }} range={range} today={today} onChange={setFilters} />
                </div>
                <Numbers cards={numbers} range={range} branch={branch} now={now} narrowed={!!branch || scope.type !== 'all'} />
              </section>
            ) : null}
          </>
        )}
      </div>
    </div>
  )
}
