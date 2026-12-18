"use client";

/**
 * The dashboard's cards over a date range: the graph first, then the
 * numbers and rankings, with "Action needed" (`aside`) beside them. On a
 * phone the aside comes right after the graph.
 *
 * Each one says what it was in the period before rather than a percentage:
 * from 1 booking to 3 is "+200%", which sounds like news and isn't.
 */
import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { formatCurrency } from "@/lib/currency";
import { formatDay } from "@/lib/appointments/board";
import { cardDef } from "@/lib/dashboard/cards";
import type { DashboardFilters } from "@/lib/dashboard/filters";
import { bookingColumns, countBy, estimatedTakings, live, noShowRate, type ApptRow } from "@/lib/dashboard/metrics";
import { previousRange, RANGE_PRESETS, type DateRange, type RangePreset } from "@/lib/dashboard/range";
import { countNewContacts, loadAppointmentsIn, loadServicePrices, loadStaffNames } from "@/lib/dashboard/range-queries";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { DateInput } from "@/components/ui/date-time-input";
import { NativeSelect } from "@/components/ui/native-select";
import { BookingsChart } from "./bookings-chart";
import { Skeleton } from "./skeleton";
import { useLoad } from "@/hooks/use-live";

/** The parts of this section, of the ones a viewer may see. */
export const NUMBER_IDS: readonly string[] = [
  "stat-bookings-today",
  "stat-completed",
  "stat-takings",
  "stat-no-show-rate",
  "metric-new-contacts",
  "bookings-line",
  "top-services",
  "staff-bookings",
];

/** The look every card on the dashboard shares. */
export const CARD = "rounded-2xl border border-border bg-card shadow-card";

/** Rows in a ranking before the rest are added up. */
const TOP = 5;

export function Numbers({
  cards,
  range,
  branch,
  now,
  narrowed,
  aside,
}: {
  cards: readonly string[];
  range: DateRange;
  branch: string | null;
  now: Date;
  /** A branch is chosen or the role sees only part: contacts still count everyone. */
  narrowed: boolean;
  aside: ReactNode;
}) {
  const t = useTranslations("Dashboard.numbers");
  const { defaultCurrency } = useAuth();
  const db = useMemo(() => createClient(), []);
  const shows = (id: string) => cards.includes(id);
  const prev = useMemo(() => previousRange(range), [range]);
  const period = `${range.fromDay}|${range.toDay}|${range.tz}`;

  const needsBookings = cards.some((id) => id !== "metric-new-contacts");
  const appts = useLoad(needsBookings ? `bookings ${period}|${branch ?? ""}` : null, now, async () => {
    const [cur, before] = await Promise.all([loadAppointmentsIn(db, range, branch), loadAppointmentsIn(db, prev, branch)]);
    return { cur, before };
  });
  const prices = useLoad(shows("stat-takings") ? "prices" : null, now, () => loadServicePrices(db));
  const names = useLoad(shows("staff-bookings") ? "staff names" : null, now, () => loadStaffNames(db));
  const contacts = useLoad(shows("metric-new-contacts") ? `contacts ${period}` : null, now, async () => {
    const [cur, before] = await Promise.all([countNewContacts(db, range), countNewContacts(db, prev)]);
    return { cur, before };
  });

  const cur = appts.data?.cur ?? null;
  const before = appts.data?.before ?? null;
  const completed = (rows: ApptRow[]) => rows.filter((r) => r.status === "completed").length;
  const num = (n: number) => new Intl.NumberFormat().format(n);
  const link = (id: string) => cardDef(id)?.href?.({ fromDay: range.fromDay, toDay: range.toDay, branch });

  /** One number worked out from the bookings of both periods. */
  const stat = (id: string, of: (rows: ApptRow[]) => number | null, show: (n: number) => string, extra?: Partial<StatProps>) =>
    shows(id) ? (
      <Stat
        label={t(id)}
        href={link(id)}
        value={cur && of(cur)}
        before={before && of(before)}
        show={show}
        loading={!cur && !appts.failed}
        failed={!cur && appts.failed}
        {...extra}
      />
    ) : null;

  const noPrices = !!cur && !!prices.data && estimatedTakings(cur, prices.data) === null;
  const day = (d: string) => formatDay(d, { day: "numeric", month: "short" });
  const compared =
    prev.fromDay === prev.toDay ? t("comparedDay", { day: day(prev.fromDay) }) : t("compared", { from: day(prev.fromDay), to: day(prev.toDay) });
  const booked = cur?.filter(live) ?? [];

  const stats = cards.filter((id) => id.startsWith("stat-") || id === "metric-new-contacts").length;
  const rankings = shows("top-services") || shows("staff-bookings");

  return (
    <div className={cn("grid grid-cols-1 gap-5", aside && cards.length > 0 && "xl:grid-cols-[minmax(0,1fr)_380px] xl:grid-rows-[auto_auto_1fr]")}>
      {shows("bookings-line") ? (
        <section className={cn(CARD, "min-w-0 p-5 xl:col-start-1")}>
          {cur ? (
            <BookingsChart columns={bookingColumns(cur, range)} />
          ) : appts.failed ? (
            <p className="py-16 text-center text-sm text-muted-foreground">{t("chartFailed")}</p>
          ) : (
            <Skeleton className="h-[260px] w-full" />
          )}
        </section>
      ) : null}

      {aside ? <div className={cn("min-w-0", cards.length > 0 && "xl:col-start-2 xl:row-span-3 xl:row-start-1")}>{aside}</div> : null}

      {stats ? (
        <section aria-label={t("title")} className="min-w-0 xl:col-start-1">
          <dl className="flex flex-wrap gap-3">
            {stat("stat-bookings-today", (r) => r.filter(live).length, num)}
            {stat("stat-completed", completed, num)}
            {stat("stat-takings", (r) => prices.data && estimatedTakings(r, prices.data), (n) => formatCurrency(n, defaultCurrency), {
              loading: (!cur && !appts.failed) || (!prices.data && !prices.failed),
              failed: (!cur && appts.failed) || (!prices.data && prices.failed),
              note: noPrices ? t("noPrices") : undefined,
            })}
            {stat("stat-no-show-rate", noShowRate, (n) => `${n}%`, { upIsGood: false })}
            {shows("metric-new-contacts") ? (
              <Stat
                label={t("metric-new-contacts")}
                href={link("metric-new-contacts")}
                value={contacts.data && contacts.data.cur}
                before={contacts.data && contacts.data.before}
                show={num}
                loading={!contacts.data && !contacts.failed}
                failed={!contacts.data && contacts.failed}
                scopeNote={narrowed ? t("wholeBusiness") : undefined}
              />
            ) : null}
          </dl>
          <p className="mt-2.5 text-[12.5px] text-muted-foreground">{compared}</p>
        </section>
      ) : null}

      {cur && rankings ? (
        <div className="grid min-w-0 items-start gap-5 sm:grid-cols-2 xl:col-start-1">
          {shows("top-services") ? (
            <Ranking
              title={t("top-services")}
              rows={countBy(booked, (r) => r.service?.trim() || null).map((r) => ({ name: r.key, count: r.count }))}
            />
          ) : null}
          {shows("staff-bookings") && names.data ? (
            <Ranking
              title={t("staff-bookings")}
              // Bookings with nobody chosen keep their own row, so the list adds up.
              rows={countBy(booked, (r) => r.doctor_id ?? "none").map((r) => ({ name: names.data!.get(r.key) ?? t("nobodyChosen"), count: r.count }))}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The period every card follows; it sits in the page header beside the branch. */
export function RangePicker({
  filters,
  range,
  today,
  onChange,
}: {
  filters: DashboardFilters;
  range: DateRange;
  today: string;
  onChange: (f: DashboardFilters) => void;
}) {
  const t = useTranslations("Dashboard.filters");
  const { branch } = filters;
  const custom = { preset: "custom" as const, from: filters.from ?? range.fromDay, to: filters.to ?? range.toDay, branch };
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {filters.preset === "custom" ? (
        <>
          <DateInput
            value={custom.from}
            max={custom.to}
            required
            onChange={(e) => onChange({ ...custom, from: e.target.value })}
            aria-label={t("from")}
            className="h-[42px] w-[140px] text-[13.5px]"
          />
          <DateInput
            value={custom.to}
            min={custom.from}
            max={today}
            required
            onChange={(e) => onChange({ ...custom, to: e.target.value })}
            aria-label={t("to")}
            className="h-[42px] w-[140px] text-[13.5px]"
          />
        </>
      ) : null}
      <NativeSelect
        aria-label={t("range")}
        value={filters.preset}
        onChange={(e) => {
          const preset = e.target.value as RangePreset;
          onChange(preset === "custom" ? { preset, from: range.fromDay, to: range.toDay, branch } : { preset, branch });
        }}
        className="h-[42px] min-w-[150px] text-[13.5px]"
      >
        {RANGE_PRESETS.map((p) => (
          <option key={p} value={p}>
            {t(p)}
          </option>
        ))}
      </NativeSelect>
    </div>
  );
}

interface StatProps {
  label: string;
  href?: string;
  value: number | null;
  before: number | null;
  show: (n: number) => string;
  loading: boolean;
  failed: boolean;
  upIsGood?: boolean;
  /** Said instead of the comparison. */
  note?: string;
  scopeNote?: string;
}

function Stat({ label, href, value, before, show, loading, failed, upIsGood = true, note, scopeNote }: StatProps) {
  const t = useTranslations("Dashboard.numbers");
  const changed = value !== null && before !== null && value !== before;
  const up = changed && value > before;
  const Arrow = up ? ArrowUp : ArrowDown;
  const text = value === null ? "–" : show(value);
  return (
    <div className={cn(CARD, "min-w-0 flex-[1_1_148px] px-4 py-3.5")}>
      <dt className="text-[13px] text-muted-foreground">{scopeNote ? `${label} (${scopeNote})` : label}</dt>
      <dd>
        {loading ? (
          <Skeleton className="my-1.5 h-7 w-20" />
        ) : (
          <span className="font-heading text-[27px] leading-10 font-semibold tracking-[-0.02em] text-foreground">
            {href ? (
              <Link
                href={href}
                className="rounded underline-offset-[6px] outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {text}
              </Link>
            ) : (
              text
            )}
          </span>
        )}
        <span className="flex min-h-5 items-center gap-1 text-[12.5px] text-muted-foreground">
          {failed ? (
            t("loadFailed")
          ) : note ? (
            note
          ) : changed ? (
            <>
              <Arrow
                className={cn("size-3.5 shrink-0", up === upIsGood ? "text-success-fg" : "text-danger-fg")}
                strokeWidth={2.2}
                aria-hidden
              />
              {up ? t("up", { before: show(before) }) : t("down", { before: show(before) })}
            </>
          ) : value !== null && before !== null ? (
            t("same")
          ) : null}
        </span>
      </dd>
    </div>
  );
}

function Ranking({ title, rows }: { title: string; rows: { name: string; count: number }[] }) {
  const t = useTranslations("Dashboard.numbers");
  const max = rows[0]?.count ?? 0;
  // One leftover row takes no more room than "1 other" would.
  const shown = rows.length <= TOP + 1 ? rows.length : TOP;
  const rest = rows.slice(shown).reduce((n, r) => n + r.count, 0);
  return (
    <div className={cn(CARD, "min-w-0 p-5")}>
      <h3 className="font-sans text-[14px] font-semibold text-foreground">{title}</h3>
      {rows.length ? (
        <ol className="mt-4 space-y-3">
          {rows.slice(0, shown).map((r, i) => (
            <li key={i}>
              <div className="flex items-baseline justify-between gap-3 text-[13px]">
                <span className="truncate text-foreground">{r.name}</span>
                <span className="font-semibold text-foreground tabular-nums">{r.count}</span>
              </div>
              <span className="mt-1 block h-1.5 rounded-r-[4px] bg-teal" style={{ width: `${(r.count / max) * 100}%` }} aria-hidden />
            </li>
          ))}
          {rest ? (
            <li className="flex justify-between gap-3 text-[13px] text-muted-foreground">
              <span>{t("others", { count: rows.length - shown })}</span>
              <span className="tabular-nums">{rest}</span>
            </li>
          ) : null}
        </ol>
      ) : (
        <p className="mt-2.5 text-[13px] text-muted-foreground">{t("nothingBooked")}</p>
      )}
    </div>
  );
}
