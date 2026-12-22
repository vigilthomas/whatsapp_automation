"use client";

/**
 * Today on the dashboard: four numbers, who's busy and who's free, the
 * day's schedule, and how full the next two weeks are. All worked out in
 * lib/dashboard/today.ts and lib/appointments/board.ts; this only draws it.
 *
 * It is for reading at a glance. Booking into an empty time, other days
 * and filters are the Appointments page's job, and every booking and day
 * here opens there.
 */
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Play } from "lucide-react";

import {
  formatClock,
  formatDay,
  minuteOfDay,
  type Board,
  type BoardAppointment,
} from "@/lib/appointments/board";
import { patientLabel } from "@/lib/appointments/model";
import type { DayMoney, DayNumbers, FullnessDay } from "@/lib/dashboard/today";
import { freeMinutes, isUnderWay } from "@/lib/dashboard/today";
import { cn } from "@/lib/utils";
import { STATUS_STYLE, StatusIcon, StatusPill } from "@/components/appointments/status";
import { CARD } from "./numbers";

const TITLE = "text-[17px] font-bold tracking-[-0.01em] text-foreground";
const FOCUS = "outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

const bookingHref = (a: BoardAppointment, day: string) => `/appointments?from=${day}&id=${a.id}`;

export function DayStats({
  numbers,
  money,
  shows,
  formatMoney,
}: {
  numbers: DayNumbers;
  /** null = no prices set; undefined = still loading. */
  money: DayMoney | null | undefined;
  shows: { booked: boolean; completed: boolean; money: boolean };
  formatMoney: (n: number) => string;
}) {
  const t = useTranslations("Dashboard.day");
  const items: { label: string; value: ReactNode; note: string }[] = [];
  if (shows.booked) items.push({ label: t("booked"), value: numbers.booked, note: t("open", { count: numbers.open }) });
  if (shows.completed) items.push({ label: t("completed"), value: numbers.completed, note: t("ofBooked", { count: numbers.booked }) });
  if (shows.booked) items.push({ label: t("cancelled"), value: numbers.cancelled, note: numbers.cancelled ? t("cancelledNote") : "" });
  if (shows.money && money !== undefined) {
    items.push({
      label: t("expected"),
      value: money ? formatMoney(money.expected) : "–",
      note: money ? t("done", { amount: formatMoney(money.done) }) : t("noPrices"),
    });
  }
  if (!items.length) return null;
  return (
    // One card cut by hairlines: the 1px gaps show the border colour behind.
    <dl aria-label={t("numbers")} className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border sm:flex">
      {items.map((s) => (
        <div key={s.label} className="min-w-0 bg-card px-4 py-3.5 last:odd:col-span-2 sm:flex-1 sm:px-5">
          <dt className="text-sm text-foreground">{s.label}</dt>
          <dd>
            <span className="block text-2xl leading-tight font-bold tracking-[-0.025em] text-foreground sm:text-[28px]">{s.value}</span>
            <span className="block min-h-5 text-[13px] text-muted-foreground">{s.note}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

const HATCH = {
  backgroundImage: "repeating-linear-gradient(135deg, var(--muted) 0 5px, var(--card-2) 5px 10px)",
};
const COLUMNS = "grid grid-cols-[150px_minmax(0,1fr)_112px]";

/** Hour marks every two hours from the first even one, so they never touch. */
function hourMarks(board: Board): number[] {
  const out: number[] = [];
  for (let m = Math.ceil(board.start / 120) * 120; m < board.end; m += 120) out.push(m);
  return out;
}
const hourLabel = (m: number) => new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: "UTC" }).format(new Date(m * 60_000));

/** Hidden on phones, where the schedule below says the same with room to read. */
export function DayLanes({ board, day, now, tz }: { board: Board; day: string; now: Date; tz: string }) {
  const t = useTranslations("Dashboard.day");
  const tb = useTranslations("Appointments.board");
  const ts = useTranslations("Appointments.status");
  const span = board.end - board.start;
  const pct = (m: number) => `${((Math.min(board.end, Math.max(board.start, m)) - board.start) / span) * 100}%`;
  const minute = minuteOfDay(now, tz);
  const showNow = minute >= board.start && minute <= board.end;

  const long = (m: number) => {
    const hours = Math.floor(m / 60);
    const minutes = m % 60;
    if (!hours) return t("minutes", { count: minutes });
    return minutes ? t("hoursMinutes", { hours, minutes }) : t("hours", { count: hours });
  };

  return (
    <section aria-labelledby="lanes-title" className={cn(CARD, "hidden px-5 pt-[18px] pb-5 md:block")}>
      <h2 id="lanes-title" className={TITLE}>
        {t("lanes")}
      </h2>
      {board.closure && !board.lanes.some((l) => l.blocks.length) ? (
        <p className="py-6 text-sm text-muted-foreground">{t("closed")}</p>
      ) : !board.lanes.length ? (
        <p className="py-6 text-sm text-muted-foreground">{t("noStaff")}</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <div className="min-w-[640px]">
            <div className={cn(COLUMNS, "h-7")} aria-hidden>
              <span />
              <div className="relative">
                {hourMarks(board).map((h) =>
                  // The current time takes over from an hour it would cover.
                  showNow && Math.abs(h - minute) < 50 ? null : (
                    <span
                      key={h}
                      className={cn("absolute top-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums", h !== board.start && "-translate-x-1/2")}
                      style={{ left: pct(h) }}
                    >
                      {hourLabel(h)}
                    </span>
                  ),
                )}
                {showNow ? (
                  <span
                    className="absolute top-0 z-10 -translate-x-1/2 rounded-full bg-[#B5311B] px-[7px] text-xs leading-[18px] font-bold whitespace-nowrap text-white"
                    style={{ left: pct(minute) }}
                  >
                    {formatClock(now, tz)}
                  </span>
                ) : null}
              </div>
              <span />
            </div>

            <ul>
              {board.lanes.map((lane) => {
                const free = freeMinutes(lane, board, minute);
                const row = 34;
                return (
                  <li key={lane.id ?? "none"} className={cn(COLUMNS, "items-center border-t border-border py-2")}>
                    <div className="min-w-0 pr-2.5 leading-tight">
                      <p className="truncate font-semibold text-foreground" title={lane.name ?? undefined}>
                        {lane.name ?? t("nobodyChosen")}
                      </p>
                      {lane.speciality ? <p className="truncate text-[12.5px] text-muted-foreground">{lane.speciality}</p> : null}
                    </div>
                    <div className="relative overflow-hidden rounded-md" style={{ height: lane.rows * row + 6, ...HATCH }}>
                      {board.open ? (
                        <span
                          className="absolute inset-y-0 bg-card bg-[linear-gradient(var(--mint),var(--mint))]"
                          style={{ left: pct(board.open.open), width: `calc(${pct(board.open.close)} - ${pct(board.open.open)})` }}
                          aria-hidden
                        />
                      ) : null}
                      {lane.away.map((a, i) => (
                        <span key={i} className="absolute inset-y-0" style={{ left: pct(a.start), width: `calc(${pct(a.end)} - ${pct(a.start)})`, ...HATCH }} aria-hidden />
                      ))}
                      {lane.blocks.map((b) => {
                        const a = b.appointment;
                        const name = patientLabel(a.contact);
                        const on = isUnderWay(a, now);
                        const label = [
                          name,
                          tb("between", { from: formatClock(a.starts_at, tz), to: formatClock(a.ends_at, tz) }),
                          a.service,
                          on ? t("underWay") : ts(a.status),
                        ]
                          .filter(Boolean)
                          .join(", ");
                        return (
                          <Link
                            key={a.id}
                            href={bookingHref(a, day)}
                            aria-label={label}
                            title={label}
                            className={cn(
                              "absolute z-[1] flex items-center gap-1 overflow-hidden rounded-md border px-1.5 text-[12.5px] font-semibold hover:ring-2 hover:ring-foreground/15",
                              FOCUS,
                              "focus-visible:z-10 focus-visible:ring-inset",
                              on ? "border-foreground bg-foreground text-background" : STATUS_STYLE[a.status],
                            )}
                            style={{
                              left: pct(b.start),
                              width: `max(24px, calc(${pct(b.end)} - ${pct(b.start)} - 2px))`,
                              top: 3 + b.row * row,
                              height: row,
                            }}
                          >
                            {on ? <Play className="size-3 shrink-0" strokeWidth={2.2} aria-hidden /> : <StatusIcon status={a.status} />}
                            <span className="truncate">{name}</span>
                          </Link>
                        );
                      })}
                      {showNow ? <span className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-[#C2371F]" style={{ left: pct(minute) }} aria-hidden /> : null}
                    </div>
                    <p className="pl-2 text-right text-[13px] font-semibold text-foreground">
                      {!lane.id ? null : lane.away.some((a) => a.type === "full") ? tb("awayDay") : free === null ? t("finished") : free === 0 ? t("full") : t("freeLeft", { time: long(free) })}
                    </p>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}

type Tab = "todo" | "over" | "all";
const OPEN = ["scheduled", "confirmed"];

export function DaySchedule({ rows, day, now, tz }: { rows: BoardAppointment[]; day: string; now: Date; tz: string }) {
  const t = useTranslations("Dashboard.day");
  const [tab, setTab] = useState<Tab>("todo");
  const lists: Record<Tab, BoardAppointment[]> = {
    todo: rows.filter((a) => OPEN.includes(a.status)),
    over: rows.filter((a) => !OPEN.includes(a.status)),
    all: rows,
  };
  const empty = { todo: t("nothingTodo"), over: t("nothingOver"), all: t("nothingAll") }[tab];
  return (
    <section aria-labelledby="schedule-title" className={cn(CARD, "min-w-0")}>
      <div className="px-5 pt-[18px]">
        <h2 id="schedule-title" className={TITLE}>
          {t("schedule")}
        </h2>
        <div role="group" aria-labelledby="schedule-title" className="mt-1.5 flex gap-[18px] border-b border-border">
          {(["todo", "over", "all"] as const).map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                "-mb-px min-h-11 border-b-[3px] text-sm transition-colors",
                FOCUS,
                tab === id ? "border-lagoon font-bold text-foreground dark:border-teal" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {t(id, { count: lists[id].length })}
            </button>
          ))}
        </div>
      </div>
      {lists[tab].length ? (
        <ul className="divide-y divide-border">
          {lists[tab].map((a) => {
            const minutes = Math.max(5, Math.round((Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60_000));
            return (
              <li key={a.id}>
                <Link
                  href={bookingHref(a, day)}
                  className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 px-5 py-3 hover:bg-card-2", FOCUS, "focus-visible:ring-inset")}
                >
                  <span className="w-[76px] shrink-0 sm:w-24">
                    <span className="block text-sm font-bold text-foreground">{formatClock(a.starts_at, tz)}</span>
                    <span className="block text-[13px] text-muted-foreground">
                      {minutes >= 60 ? (minutes % 60 ? t("hoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 }) : t("hours", { count: minutes / 60 })) : t("minutes", { count: minutes })}
                    </span>
                  </span>
                  <span className="min-w-[140px] flex-1">
                    <span className={cn("block text-sm font-semibold break-words text-foreground", a.status === "cancelled" && "text-muted-foreground line-through")}>
                      {patientLabel(a.contact)}
                    </span>
                    <span className="block text-sm text-muted-foreground">{[a.service, a.doctor?.name].filter(Boolean).join(", ")}</span>
                  </span>
                  {isUnderWay(a, now) ? (
                    <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-foreground px-2 text-xs font-medium text-background">
                      <Play className="size-3" strokeWidth={2.2} aria-hidden />
                      {t("underWay")}
                    </span>
                  ) : (
                    <StatusPill status={a.status} />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="px-5 py-9 text-center">
          <p className="font-semibold text-foreground">{empty}</p>
          <p className="mt-1 text-sm text-muted-foreground">{t("nothingHint")}</p>
        </div>
      )}
      <div className="border-t border-border px-3 py-2">
        <Link href="/appointments" className={cn("inline-flex min-h-10 items-center rounded-lg px-2 text-sm font-semibold text-foreground underline-offset-4 hover:underline", FOCUS)}>
          {t("openCalendar")}
        </Link>
      </div>
    </section>
  );
}

export function TwoWeeks({ days, today }: { days: FullnessDay[]; today: string }) {
  const t = useTranslations("Dashboard.day");
  return (
    <section aria-labelledby="weeks-title" className={cn(CARD, "min-w-0 px-5 py-[18px]")}>
      <h2 id="weeks-title" className={TITLE}>
        {t("weeks")}
      </h2>
      <p className="mt-0.5 mb-3 text-[13px] text-muted-foreground">{t("weeksHint")}</p>
      <ul className="grid grid-cols-7 gap-x-0.5 gap-y-1.5">
        {days.map((d) => {
          const long = formatDay(d.day, { weekday: "long", day: "numeric", month: "long" });
          const label = d.closed && !d.count ? t("dayClosed", { day: long }) : t("dayLabel", { day: long, count: d.count });
          return (
            <li key={d.day}>
              <Link
                href={`/appointments?from=${d.day}`}
                aria-label={label}
                title={label}
                className={cn(
                  "grid justify-items-center gap-0.5 rounded-lg border py-1.5 hover:bg-mint",
                  FOCUS,
                  d.day === today ? "border-lagoon bg-mint dark:border-teal" : "border-transparent",
                )}
              >
                <span className="text-xs text-muted-foreground">{formatDay(d.day, { weekday: "short" })}</span>
                <span className="flex h-[26px] items-end">
                  {/* A closed or empty day has no bar; the smallest one is still visible. */}
                  {d.count ? <span className="block w-3.5 rounded-t-[3px] bg-lagoon/50 dark:bg-teal/60" style={{ height: Math.max(4, Math.round(d.share * 26)) }} /> : null}
                </span>
                <span className={cn("text-sm text-foreground tabular-nums", d.day === today && "font-bold", d.closed && "text-muted-foreground")}>
                  {formatDay(d.day, { day: "numeric" })}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
