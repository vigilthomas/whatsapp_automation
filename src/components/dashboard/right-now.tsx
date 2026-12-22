'use client';

/**
 * "Right now": the panel beside the dashboard — the clock, who is
 * next, bookings still to confirm, and today's earnings. On a wide screen
 * it runs down the right edge; below that it is a card under the greeting.
 *
 * Its tint comes from the main colour and the next-patient box from the menu's,
 * so it follows the theme and Settings → Branding. It folds down to a slim
 * strip (a single row on small screens) that still shows the time, who is
 * next and how many to confirm; this browser remembers which.
 *
 * Each part is left out (undefined) for a role that may not see it.
 */
import Link from 'next/link';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  ChevronDown,
  ChevronUp,
  PanelRightClose,
  PanelRightOpen,
} from 'lucide-react';

import { useBookingStatus } from '@/hooks/use-booking-status';
import {
  formatClock,
  formatDay,
  type BoardAppointment,
} from '@/lib/appointments/board';
import { patientLabel } from '@/lib/appointments/model';
import { initialsOf } from '@/lib/avatar';
import { addDays, localDay } from '@/lib/booking/slots';
import type { DayMoney } from '@/lib/dashboard/today';
import { cn } from '@/lib/utils';

const SHOWN = 4;
const STORAGE_KEY = 'wacrm:dashboard:right-now-open';

/** Open unless it was folded here before. Storage can be blocked. */
function readOpen(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

const TITLE = 'text-[17px] font-bold tracking-[-0.01em]';
const FOCUS = 'outline-none focus-visible:ring-3 focus-visible:ring-ring/60';
const BUTTON = cn(
  'inline-flex min-h-11 items-center justify-center rounded-[9px] border border-panel-line bg-card px-3.5 text-sm font-semibold text-foreground transition-colors hover:bg-card-2 disabled:opacity-60',
  FOCUS
);

export function RightNow({
  next,
  confirm,
  money,
  now,
  tz,
  canEdit,
  onChanged,
  formatMoney,
  className,
}: {
  /** null = nobody; "loading" and "failed" say so. */
  next: BoardAppointment | null | 'loading' | 'failed' | undefined;
  confirm: BoardAppointment[] | 'loading' | 'failed' | undefined;
  money: DayMoney | null | undefined;
  now: Date;
  tz: string;
  canEdit: boolean;
  onChanged: () => void;
  formatMoney: (n: number) => string;
  className?: string;
}) {
  const t = useTranslations('Dashboard.now');
  const tt = useTranslations('Dashboard.todo');
  const { saving, setStatus } = useBookingStatus(onChanged);
  const [all, setAll] = useState(false);
  // The page only mounts this once it's running in the browser (`ready`),
  // so reading storage here can't differ from server-rendered markup.
  const [open, setOpen] = useState(readOpen);
  const toggle = () => {
    setOpen(!open);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(!open));
    } catch {
      // Blocked storage: it still folds, it just won't be remembered.
    }
  };
  const today = localDay(now, tz);

  const dayWord = (a: BoardAppointment) => {
    const d = localDay(new Date(a.starts_at), tz);
    if (d === today) return tt('today');
    if (d === addDays(today, 1)) return tt('tomorrow');
    return formatDay(d, { weekday: 'short', day: 'numeric', month: 'short' });
  };
  const when = (a: BoardAppointment) =>
    tt('when', { day: dayWord(a), time: formatClock(a.starts_at, tz) });
  /** Just the time when it's today. */
  const whenShort = (a: BoardAppointment) =>
    localDay(new Date(a.starts_at), tz) === today
      ? formatClock(a.starts_at, tz)
      : when(a);
  const person = next && typeof next === 'object' ? next : null;
  const href = (a: BoardAppointment) =>
    `/appointments?from=${localDay(new Date(a.starts_at), tz)}&id=${a.id}`;

  return (
    <aside
      aria-label={t('title')}
      className={cn(
        'bg-panel text-foreground border-panel-line border xl:border-y-0 xl:border-r-0',
        open ? 'xl:w-[304px]' : 'xl:w-[72px]',
        className
      )}
    >
      {/* On a wide screen the contents stay in view while the page scrolls;
          a list taller than the window scrolls on its own. */}
      <div
        className={cn(
          'xl:sticky xl:-top-[26px] xl:max-h-[calc(100dvh-60px)] xl:overflow-y-auto',
          open
            ? 'px-5 py-[18px] xl:px-[22px] xl:py-[26px]'
            : 'flex items-center gap-3 py-2 pr-2 pl-5 xl:flex-col xl:gap-4 xl:px-1.5 xl:py-[18px]'
        )}
      >
        <div
          className={cn(
            'flex justify-between gap-2',
            open
              ? 'mb-3 items-start xl:mb-4'
              : 'min-w-0 flex-1 items-center xl:flex-none xl:flex-col-reverse'
          )}
        >
          <div
            className={
              open
                ? undefined
                : 'flex min-w-0 flex-wrap items-baseline gap-x-3 xl:block xl:text-center'
            }
          >
            <h2 className={open ? TITLE : 'text-sm font-bold xl:sr-only'}>
              {t('title')}
            </h2>
            <p
              className={
                open
                  ? 'text-[28px] leading-[1.05] font-bold tracking-[-0.035em] xl:mt-0.5 xl:text-[42px]'
                  : 'text-sm font-bold'
              }
            >
              {formatClock(now, tz)}
            </p>
            {!open && person ? (
              <p className="min-w-0 truncate text-sm xl:hidden">
                {t('next', { when: whenShort(person) })}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={toggle}
            aria-label={open ? t('collapse') : t('expand')}
            title={open ? t('collapse') : t('expand')}
            className={cn(
              'hover:bg-panel-line grid size-11 shrink-0 place-items-center rounded-lg transition-colors',
              open && '-mt-2 -mr-2',
              FOCUS
            )}
          >
            {open ? (
              <>
                <ChevronUp className="size-5 xl:hidden" aria-hidden />
                <PanelRightClose
                  className="hidden size-5 xl:block"
                  aria-hidden
                />
              </>
            ) : (
              <>
                <ChevronDown className="size-5 xl:hidden" aria-hidden />
                <PanelRightOpen
                  className="hidden size-5 xl:block"
                  aria-hidden
                />
              </>
            )}
          </button>
        </div>
        {open ? (
          <div className="grid gap-x-7 gap-y-5 sm:grid-cols-2 xl:flex xl:flex-col xl:gap-[26px]">
            <div>
              {next === undefined ? null : next === 'loading' ? (
                <div
                  className="bg-panel-line h-36 animate-pulse rounded-xl"
                  aria-busy="true"
                />
              ) : next === 'failed' ? (
                <p className="text-sm">{tt('loadFailed')}</p>
              ) : next ? (
                <div className="bg-sidebar text-menu-ink rounded-xl p-4">
                  <p className="text-sm">
                    {t('next', { when: whenShort(next) })}
                  </p>
                  <div className="mt-2 mb-1.5 flex items-center gap-3">
                    <span
                      className="bg-menu-ink text-sidebar grid size-[42px] shrink-0 place-items-center rounded-full text-[13px] font-bold"
                      aria-hidden
                    >
                      {initialsOf(patientLabel(next.contact))}
                    </span>
                    <p className="min-w-0 text-[22px] leading-[1.15] font-bold tracking-[-0.02em] break-words">
                      {patientLabel(next.contact)}
                    </p>
                  </div>
                  {next.service ? (
                    <p className="text-sm">{next.service}</p>
                  ) : null}
                  {next.doctor ? (
                    <p className="text-sm">{next.doctor.name}</p>
                  ) : null}
                  <Link
                    href={href(next)}
                    className={cn(
                      BUTTON,
                      'bg-menu-ink text-sidebar hover:bg-menu-ink/85 focus-visible:ring-menu-ink/70 mt-3.5 w-full border-transparent'
                    )}
                  >
                    {t('open')}
                  </Link>
                </div>
              ) : (
                <p className="text-sm">{t('nextNone')}</p>
              )}
            </div>

            {confirm === undefined ? null : (
              <div>
                <h2 className={cn(TITLE, 'mb-2')}>
                  {t('confirm', {
                    count: Array.isArray(confirm) ? confirm.length : 0,
                  })}
                </h2>
                {confirm === 'loading' ? (
                  <div
                    className="bg-panel-line h-24 animate-pulse rounded-xl"
                    aria-busy="true"
                  />
                ) : confirm === 'failed' ? (
                  <p className="text-sm">{tt('loadFailed')}</p>
                ) : confirm.length ? (
                  <>
                    <ul>
                      {(all ? confirm : confirm.slice(0, SHOWN)).map((a) => (
                        <li
                          key={a.id}
                          className="border-panel-line flex items-center justify-between gap-2.5 border-t py-2.5"
                        >
                          <Link
                            href={href(a)}
                            className={cn(
                              'min-w-0 rounded text-sm underline-offset-4 hover:underline',
                              FOCUS
                            )}
                          >
                            <span className="block font-semibold break-words">
                              {patientLabel(a.contact)}
                            </span>
                            <span className="block text-[13px]">
                              {a.service ? `${when(a)}, ${a.service}` : when(a)}
                            </span>
                          </Link>
                          {canEdit ? (
                            <button
                              type="button"
                              className={cn(BUTTON, 'shrink-0')}
                              aria-label={t('confirmPerson', {
                                name: patientLabel(a.contact),
                              })}
                              disabled={saving === a.id}
                              onClick={() => void setStatus(a, 'confirmed')}
                            >
                              {tt('doConfirm')}
                            </button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    {confirm.length > SHOWN ? (
                      <button
                        type="button"
                        onClick={() => setAll((v) => !v)}
                        className={cn(
                          'min-h-11 rounded text-sm font-semibold underline underline-offset-4',
                          FOCUS
                        )}
                      >
                        {all
                          ? tt('showFewer')
                          : tt('showAll', { count: confirm.length })}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <p className="text-sm">{t('confirmNone')}</p>
                )}
              </div>
            )}

            {money ? (
              <div>
                <h2 className={TITLE}>{t('money')}</h2>
                <p className="text-[28px] leading-[1.3] font-bold tracking-[-0.03em]">
                  {formatMoney(money.done)}
                </p>
                <p className="text-sm">
                  {t('ofExpected', { amount: formatMoney(money.expected) })}
                </p>
              </div>
            ) : null}
          </div>
        ) : (
          // Folded on a wide screen: the next person and the count to confirm.
          <div className="hidden flex-col items-center gap-4 xl:flex">
            {person ? (
              <Link
                href={href(person)}
                aria-label={`${t('next', { when: whenShort(person) })}: ${patientLabel(person.contact)}`}
                title={`${t('next', { when: whenShort(person) })}: ${patientLabel(person.contact)}`}
                className={cn(
                  'bg-sidebar text-menu-ink grid size-11 place-items-center rounded-full text-[13px] font-bold',
                  FOCUS
                )}
              >
                {initialsOf(patientLabel(person.contact))}
              </Link>
            ) : null}
            {Array.isArray(confirm) && confirm.length ? (
              <button
                type="button"
                onClick={toggle}
                aria-label={t('confirmCount', { count: confirm.length })}
                title={t('confirmCount', { count: confirm.length })}
                className={cn(
                  'bg-warn-bg text-warn-fg grid size-11 place-items-center rounded-full text-sm font-bold',
                  FOCUS
                )}
              >
                {confirm.length}
              </button>
            ) : null}
          </div>
        )}
      </div>
    </aside>
  );
}
