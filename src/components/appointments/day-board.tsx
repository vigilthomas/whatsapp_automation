"use client";

/**
 * The Appointments calendar: one day, one lane per person across the
 * opening hours, bookings as blocks, leave hatched, a line at the current
 * time. The strip above it picks the day. A block opens its appointment;
 * an empty time starts a new one with that person. What it shows is worked
 * out in lib/appointments/board.ts; this only draws it.
 *
 * Phones get the same day as a list: lanes need width to mean anything.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight, CircleAlert, Plus } from "lucide-react";

import { localDay, zonedInstant } from "@/lib/booking/slots";
import type { ClinicSettings } from "@/lib/clinic/settings";
import {
  buildBoard,
  formatClock,
  formatDay,
  minuteOfDay,
  weekStrip,
  type Block,
  type Board,
  type BoardAppointment,
  type BoardLeave,
  type BoardStaff,
  type Lane,
} from "@/lib/appointments/board";
import { patientLabel } from "@/lib/appointments/model";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Skeleton } from "@/components/dashboard/skeleton";
import { STATUS_STYLE, StatusIcon, StatusPill } from "./status";

export interface BoardPeople {
  /** The people with a lane. */
  staff: BoardStaff[];
  leaves: BoardLeave[];
  clinic: ClinicSettings;
}

/** Width of one hour before the board starts to scroll: wide enough to read a name in half an hour, or to fit an empty day. */
const HOUR_PX = { booked: 124, empty: 74 };
const ROW_PX = 46;
const LANE_PAD_PX = 7;

const HATCH = {
  backgroundImage:
    "repeating-linear-gradient(135deg, color-mix(in oklab, var(--muted-foreground) 26%, transparent) 0 1px, transparent 1px 7px)",
};

const hourLabel = (minutes: number) =>
  new Intl.DateTimeFormat(undefined, { hour: "numeric", timeZone: "UTC" }).format(new Date(minutes * 60_000));

/** Minutes a click on an empty time snaps to. */
const SNAP = 15;

export function DayBoard({
  appointments,
  people,
  failed,
  weekFrom,
  day,
  today,
  now,
  tz,
  partial,
  onPickDay,
  onMoveWeek,
  onOpen,
  onAdd,
}: {
  /** The bookings of the seven days from `weekFrom`; null while loading. */
  appointments: BoardAppointment[] | null;
  people: BoardPeople | null;
  failed: boolean;
  weekFrom: string;
  day: string;
  today: string;
  now: Date;
  tz: string;
  /** A filter hides some bookings, so an empty lane isn't "free". */
  partial: boolean;
  onPickDay: (day: string) => void;
  onMoveWeek: (by: 1 | -1) => void;
  onOpen: (id: string) => void;
  /** Start a booking at an empty time; left out when the viewer can't. */
  onAdd?: (start: Date, staffId: string | null) => void;
}) {
  const t = useTranslations("Appointments.board");
  const board = useMemo(() => appointments && people && buildBoard({ day, tz, appointments, ...people }), [appointments, people, day, tz]);

  return (
    <section aria-label={t("title")} className="rounded-2xl border border-border bg-card shadow-card">
      <DayStrip
        days={appointments && people ? weekStrip(weekFrom, appointments, people.clinic, tz) : null}
        from={weekFrom}
        day={day}
        today={today}
        partial={partial}
        onPick={onPickDay}
        onMove={onMoveWeek}
      />
      {board ? (
        <BoardBody board={board} day={day} today={today} now={now} tz={tz} partial={partial} onOpen={onOpen} onAdd={onAdd} />
      ) : failed ? (
        <p className="flex items-center justify-center gap-2 border-t border-border px-5 py-14 text-sm text-muted-foreground">
          <CircleAlert className="size-4" strokeWidth={1.75} aria-hidden /> {t("loadFailed")}
        </p>
      ) : (
        <div className="space-y-3 border-t border-border p-5" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
      )}
    </section>
  );
}

function DayStrip({
  days,
  from,
  day,
  today,
  partial,
  onPick,
  onMove,
}: {
  days: ReturnType<typeof weekStrip> | null;
  from: string;
  day: string;
  today: string;
  partial: boolean;
  onPick: (day: string) => void;
  onMove: (by: 1 | -1) => void;
}) {
  const t = useTranslations("Appointments.board");
  const blank = Array.from({ length: 7 }, (_, i) => ({ day: `${from}#${i}`, count: 0, closed: false }));
  const arrow = "w-6 shrink-0 text-muted-foreground sm:w-8";
  return (
    <div className="flex items-center gap-1 p-2 sm:gap-2 sm:p-3">
      <Button variant="ghost" size="icon" className={arrow} aria-label={t("previousWeek")} onClick={() => onMove(-1)}>
        <ChevronLeft />
      </Button>
      <div role="group" aria-label={t("pickDay")} className="grid min-w-0 flex-1 grid-cols-7 gap-1">
        {(days ?? blank).map((d) =>
          !days ? (
            <Skeleton key={d.day} className="h-[62px] rounded-xl" />
          ) : (
            <button
              key={d.day}
              type="button"
              aria-pressed={d.day === day}
              aria-label={[
                formatDay(d.day, { weekday: "long", day: "numeric", month: "long" }),
                d.closed ? t("closed") : null,
                t("count", { count: d.count }),
              ]
                .filter(Boolean)
                .join(", ")}
              onClick={() => onPick(d.day)}
              className={cn(
                "flex h-[62px] min-w-0 flex-col items-center justify-center rounded-lg sm:rounded-xl text-center transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                d.day === day ? "bg-primary text-primary-foreground" : "hover:bg-muted",
              )}
            >
              <span className={cn("max-w-full truncate text-[11.5px]", d.day !== day && "text-muted-foreground")}>
                {d.day === today ? t("today") : formatDay(d.day, { weekday: "short" })}
              </span>
              <span className={cn("font-heading text-[17px] leading-[22px] font-semibold", d.closed && d.day !== day && "text-muted-foreground")}>
                {formatDay(d.day, { day: "numeric" })}
              </span>
              <span
                className={cn(
                  "max-w-full truncate text-[11.5px]",
                  d.day !== day && (d.count ? "font-medium text-foreground" : "text-muted-foreground"),
                )}
              >
                {d.closed && !d.count ? (
                  t("closed")
                ) : (
                  <>
                    <span className="sm:hidden">{d.count || "–"}</span>
                    <span className="hidden sm:inline">{d.count ? t("count", { count: d.count }) : partial ? "–" : t("free")}</span>
                  </>
                )}
              </span>
            </button>
          ),
        )}
      </div>
      <Button variant="ghost" size="icon" className={arrow} aria-label={t("nextWeek")} onClick={() => onMove(1)}>
        <ChevronRight />
      </Button>
    </div>
  );
}

interface BodyProps {
  board: Board;
  day: string;
  today: string;
  now: Date;
  tz: string;
  partial: boolean;
  onOpen: (id: string) => void;
  onAdd?: (start: Date, staffId: string | null) => void;
}

function BoardBody(props: BodyProps) {
  const { board, day, tz, partial, onOpen } = props;
  const t = useTranslations("Appointments.board");
  const ts = useTranslations("Appointments.status");
  const blocks = board.lanes.flatMap((l) => l.blocks);
  const statuses = (["scheduled", "confirmed", "completed", "no_show"] as const).filter((s) =>
    blocks.some((b) => b.appointment.status === s),
  );
  const anyAway = board.lanes.some((l) => l.away.length);
  const c = board.closure;
  const closedText = !c
    ? null
    : c.kind === "weekly"
      ? t("closedWeekly", { weekday: formatDay(day, { weekday: "long" }) })
      : (c.kind === "holiday" ? c.name : c.reason)
        ? t("closedFor", { reason: c.kind === "holiday" ? c.name : c.reason })
        : t("closedDay");
  return (
    <TooltipProvider delay={150}>
      {closedText && blocks.length ? <p className="border-t border-border px-5 py-2.5 text-[13px] text-muted-foreground">{closedText}</p> : null}

      {closedText && !blocks.length ? (
        <p className="border-t border-border px-5 py-14 text-center text-sm text-muted-foreground">{closedText}</p>
      ) : !board.lanes.length ? (
        <p className="border-t border-border px-5 py-14 text-center text-sm text-muted-foreground">{t("noStaff")}</p>
      ) : (
        <>
          <Lanes {...props} />
          <Agenda board={board} tz={tz} partial={partial} onOpen={onOpen} />
        </>
      )}

      {statuses.length || anyAway ? (
        <div className="hidden flex-wrap items-center gap-x-5 gap-y-2 border-t border-border px-5 py-3 text-[12.5px] text-muted-foreground md:flex">
          {statuses.map((s) => (
            <span key={s} className="inline-flex items-center gap-2">
              <span className={cn("h-3.5 w-5 rounded-[4px] border", STATUS_STYLE[s])} aria-hidden />
              {ts(s)}
            </span>
          ))}
          {anyAway ? (
            <span className="inline-flex items-center gap-2">
              <span className="h-3.5 w-5 rounded-[4px] border border-border" style={HATCH} aria-hidden />
              {t("away")}
            </span>
          ) : null}
        </div>
      ) : null}
    </TooltipProvider>
  );
}

function Lanes({ board, day, today, now, tz, partial, onOpen, onAdd }: BodyProps) {
  const t = useTranslations("Appointments.board");
  const span = board.end - board.start;
  const pct = (m: number) => `${((Math.min(board.end, Math.max(board.start, m)) - board.start) / span) * 100}%`;
  const hours = Array.from({ length: span / 60 + 1 }, (_, i) => board.start + i * 60);
  const minute = minuteOfDay(now, tz);
  const showNow = day === today && minute >= board.start && minute <= board.end;

  // On a narrow window the hours scroll sideways: open at the current one.
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el || day !== localDay(new Date(), tz)) return;
    const at = (minuteOfDay(new Date(), tz) - board.start) / (board.end - board.start);
    el.scrollLeft = Math.max(0, at * (el.scrollWidth - 180) - (el.clientWidth - 180) / 3);
    // Only when another day opens, not on every refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day]);

  return (
    <div ref={scroller} className="hidden max-h-[600px] overflow-auto border-t border-border md:block">
      <div className="grid w-full grid-cols-[180px_minmax(0,1fr)]" style={{ minWidth: 180 + (span / 60) * (board.lanes.some((l) => l.blocks.length) ? HOUR_PX.booked : HOUR_PX.empty) }}>
        <div className="sticky top-0 left-0 z-30 bg-card" />
        <div className="sticky top-0 z-20 h-9 bg-card" aria-hidden>
          <div className="relative mr-6 h-full">
            {hours.map((h) => {
              // The current time takes over from an hour label it would cover.
              const hidden = showNow && Math.abs(h - minute) < 44;
              return (
                <span
                  key={h}
                  className={cn("absolute bottom-1.5 text-[11.5px] whitespace-nowrap text-muted-foreground tabular-nums", h !== board.start && "-translate-x-1/2", hidden && "invisible")}
                  style={{ left: pct(h) }}
                >
                  {hourLabel(h)}
                </span>
              );
            })}
            {showNow ? (
              <span
                className="absolute bottom-1 -translate-x-1/2 rounded-full bg-foreground px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap text-background tabular-nums"
                style={{ left: pct(minute) }}
              >
                {formatClock(now, tz)}
              </span>
            ) : null}
          </div>
        </div>

        {board.lanes.map((lane) => (
          <LaneRow
            key={lane.id ?? "none"}
            lane={lane}
            board={board}
            hours={hours}
            pct={pct}
            nowAt={showNow ? pct(minute) : null}
            tz={tz}
            partial={partial}
            onOpen={onOpen}
            onAdd={onAdd && ((m) => onAdd(zonedInstant(day, m, tz), lane.id))}
            // Nothing can be booked in the past.
            addFrom={day > today ? board.start : day === today ? minute : board.end}
            awayLabel={awayLabel(lane, t)}
          />
        ))}
      </div>
    </div>
  );
}

type T = ReturnType<typeof useTranslations<"Appointments.board">>;

/** "On leave", "Away until 1 pm": the whole sentence for a lane's leave, if any. */
function awayLabel(lane: Lane, t: T): string | null {
  const a = lane.away[0];
  if (!a) return null;
  if (a.type === "half_am") return t("awayMorning");
  if (a.type === "half_pm") return t("awayAfternoon");
  if (a.type === "late") return t("awayLate");
  return t("awayDay");
}

function LaneRow({
  lane,
  board,
  hours,
  pct,
  nowAt,
  tz,
  partial,
  onOpen,
  onAdd,
  addFrom,
  awayLabel,
}: {
  lane: Lane;
  board: Board;
  hours: number[];
  pct: (m: number) => string;
  nowAt: string | null;
  tz: string;
  partial: boolean;
  onOpen: (id: string) => void;
  onAdd?: (minute: number) => void;
  addFrom: number;
  awayLabel: string | null;
}) {
  const t = useTranslations("Appointments.board");
  const height = lane.rows * ROW_PX + LANE_PAD_PX * 2;
  const free = lane.blocks.length === 0;
  // The empty time under the pointer. Blocks sit on top and don't count.
  const [over, setOver] = useState<number | null>(null);
  const minuteAt = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const m = board.start + ((e.clientX - box.left) / box.width) * (board.end - board.start);
    const snapped = Math.floor(m / SNAP) * SNAP;
    return e.target === e.currentTarget && snapped >= addFrom && snapped < board.end ? snapped : null;
  };
  const width = (from: number, to: number) => `calc(${pct(to)} - ${pct(from)})`;
  return (
    <>
      <div className="sticky left-0 z-20 flex min-w-0 flex-col justify-center border-t border-border bg-card py-2 pr-3 pl-5" style={{ minHeight: height }}>
        <span className="truncate text-[13.5px] font-semibold text-foreground" title={lane.name ?? undefined}>
          {lane.name ?? t("nobodyChosen")}
        </span>
        <span className="truncate text-[12px] text-muted-foreground">
          {awayLabel ?? (free ? (partial ? t("noMatch") : t("free")) : t("count", { count: lane.blocks.length }))}
        </span>
      </div>
      <div className="border-t border-border">
        {/* A shortcut for the mouse; "Add" above the calendar does the same for everyone. */}
        <div
          className={cn("relative mr-6 h-full", over !== null && "cursor-pointer")}
          onMouseMove={onAdd && ((e) => setOver(minuteAt(e)))}
          onMouseLeave={() => setOver(null)}
          onClick={(e) => {
            const m = minuteAt(e);
            if (m !== null) onAdd?.(m);
          }}
        >
          {hours.map((h) => (
            <span key={h} className="pointer-events-none absolute inset-y-0 w-px bg-border/70" style={{ left: pct(h) }} aria-hidden />
          ))}
          {/* Outside opening hours (a booking there widened the board). */}
          {board.open && board.open.open > board.start ? (
            <span className="pointer-events-none absolute inset-y-0 left-0 bg-sunken/70" style={{ width: pct(board.open.open) }} aria-hidden />
          ) : null}
          {board.open && board.open.close < board.end ? (
            <span className="pointer-events-none absolute inset-y-0 right-0 bg-sunken/70" style={{ left: pct(board.open.close) }} aria-hidden />
          ) : null}
          {lane.away.map((a, i) => (
            <span key={i} className="pointer-events-none absolute inset-y-0 bg-sunken/60" style={{ left: pct(a.start), width: width(a.start, a.end), ...HATCH }} aria-hidden />
          ))}
          {nowAt ? <span className="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2 bg-foreground" style={{ left: nowAt }} aria-hidden /> : null}
          {over !== null ? (
            <span
              className="pointer-events-none absolute flex items-center gap-1 rounded-lg bg-foreground px-2 text-[12px] font-semibold whitespace-nowrap text-background"
              style={{ left: pct(over), top: LANE_PAD_PX + 9, height: 26 }}
              aria-hidden
            >
              <Plus className="size-3" strokeWidth={2.5} />
              {formatClock(zonedInstant("2026-01-01", over, "UTC"), "UTC")}
            </span>
          ) : null}
          {lane.blocks.map((b) => (
            <BlockButton
              key={b.appointment.id}
              block={b}
              tz={tz}
              onOpen={onOpen}
              style={{
                left: pct(b.start),
                // 2px of ground between neighbours.
                width: `max(26px, calc(${pct(b.end)} - ${pct(b.start)} - 2px))`,
                top: LANE_PAD_PX + b.row * ROW_PX,
                height: ROW_PX - 2,
              }}
            />
          ))}
        </div>
      </div>
    </>
  );
}

function BlockButton({ block, tz, onOpen, style }: { block: Block; tz: string; onOpen: (id: string) => void; style: React.CSSProperties }) {
  const t = useTranslations("Appointments.board");
  const ts = useTranslations("Appointments.status");
  const a = block.appointment;
  const name = patientLabel(a.contact);
  const time = t("between", { from: formatClock(a.starts_at, tz), to: formatClock(a.ends_at, tz) });
  const status = ts(a.status);
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            onClick={() => onOpen(a.id)}
            aria-label={[name, time, a.service, status].filter(Boolean).join(", ")}
            style={style}
            className={cn(
              "absolute flex flex-col justify-center overflow-hidden rounded-lg border px-1.5 text-left leading-tight transition-shadow hover:ring-2 hover:ring-foreground/15 outline-none focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring/50",
              STATUS_STYLE[a.status],
            )}
          />
        }
      >
        <span className="flex items-center gap-1 text-[12.5px] font-semibold">
          <StatusIcon status={a.status} />
          <span className="truncate">{name}</span>
        </span>
        {a.service ? <span className="truncate text-[11.5px] opacity-80">{a.service}</span> : null}
      </TooltipTrigger>
      <TooltipContent className="flex-col items-start gap-0.5">
        <span className="font-semibold">{name}</span>
        <span>{time}</span>
        {a.service ? <span>{a.service}</span> : null}
        <span>
          {status}
          {a.source === "whatsapp" ? `, ${t("viaWhatsApp")}` : ""}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}

/** The same day as a list, for phones. */
function Agenda({ board, tz, partial, onOpen }: { board: Board; tz: string; partial: boolean; onOpen: (id: string) => void }) {
  const t = useTranslations("Appointments.board");
  const rows = board.lanes
    .flatMap((l) => l.blocks.map((b) => ({ ...b, with: l.name })))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const away = board.lanes.filter((l) => l.away.length);
  return (
    <div className="border-t border-border md:hidden">
      {rows.length ? (
        <ul className="divide-y divide-border">
          {rows.map(({ appointment: a, with: person }) => (
            <li key={a.id}>
              <button type="button" onClick={() => onOpen(a.id)} className="flex w-full gap-3 px-4 py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset">
                <span className="w-[68px] shrink-0 pt-px text-[13px] font-semibold text-foreground tabular-nums">{formatClock(a.starts_at, tz)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{patientLabel(a.contact)}</span>
                  <span className="block truncate text-[12.5px] text-muted-foreground">
                    {a.service && person ? t("serviceWith", { service: a.service, name: person }) : (a.service ?? person)}
                  </span>
                </span>
                <StatusPill status={a.status} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-5 py-10 text-center text-sm text-muted-foreground">{partial ? t("noMatch") : t("nothing")}</p>
      )}
      {away.map((l) => (
        <p key={l.id} className="border-t border-border px-4 py-2.5 text-[12.5px] text-muted-foreground">
          {t("personAway", { name: l.name ?? "", when: awayLabel(l, t) ?? "" })}
        </p>
      ))}
    </div>
  );
}
