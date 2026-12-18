"use client";

/**
 * The Appointments list: a table on a computer, cards by day on a phone.
 * A row opens the appointment. The button at the end is the one thing
 * someone most likely wants next (`nextStep`); the rest is in the menu.
 */
import { useTranslations } from "next-intl";
import { MoreHorizontal } from "lucide-react";

import { formatClock, formatDay } from "@/lib/appointments/board";
import { nextStep } from "@/lib/appointments/filters";
import { patientLabel, type Appointment, type AppointmentAction } from "@/lib/appointments/model";
import { localDay } from "@/lib/booking/slots";
import { Button } from "@/components/ui/button";
import { DataTable, useTableLayout, type DataColumn, type TableController } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useDurationLabel } from "@/components/ui/duration-input";
import { StatusPill } from "./status";

/**
 * The table's columns and layout. The page creates it (so "Export CSV"
 * exports exactly the columns on screen) and passes it to the list.
 */
export function useAppointmentTable(tz: string): TableController<Appointment> {
  const t = useTranslations("Appointments.list");
  const tStatus = useTranslations("Appointments.status");
  const tSource = useTranslations("Appointments.source");
  const durationLabel = useDurationLabel();
  const date = (a: Appointment) => formatDay(localDay(new Date(a.starts_at), tz), { weekday: "short", day: "numeric", month: "short" });
  const duration = (a: Appointment) => durationLabel((Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60_000);

  const text = (id: string, header: string, width: number, value: (a: Appointment) => string, hidden = false): DataColumn<Appointment> => ({
    id,
    header,
    width,
    defaultHidden: hidden,
    exportValue: value,
    cell: (a) => value(a) || <span className="text-muted-foreground">–</span>,
  });

  const columns: DataColumn<Appointment>[] = [
    { ...text("token", t("token"), 150, (a) => a.token ?? ""), className: "whitespace-nowrap font-medium text-foreground tabular-nums" },
    { ...text("date", t("date"), 115, date), className: "whitespace-nowrap" },
    {
      ...text("time", t("time"), 95, (a) => formatClock(a.starts_at, tz)),
      className: "whitespace-nowrap font-semibold text-foreground tabular-nums",
    },
    {
      ...text("patient", t("patient"), 175, (a) => patientLabel(a.contact)),
      hideable: false,
      cell: (a) => (
        <span className="block min-w-0">
          <span className="block truncate font-semibold text-foreground">{patientLabel(a.contact)}</span>
          {a.contact?.name ? <span className="block truncate text-[12px] text-muted-foreground">{a.contact.phone}</span> : null}
        </span>
      ),
    },
    text("phone", t("phone"), 150, (a) => a.contact?.phone ?? "", true),
    text("service", t("service"), 150, (a) => a.service),
    text("doctor", t("doctor"), 150, (a) => a.doctor?.name ?? ""),
    text("branch", t("branch"), 130, (a) => a.branch?.name ?? "", true),
    text("duration", t("duration"), 100, duration, true),
    text("ends", t("ends"), 100, (a) => formatClock(a.ends_at, tz), true),
    { ...text("status", t("status"), 135, (a) => tStatus(a.status)), cell: (a) => <StatusPill status={a.status} /> },
    text("source", t("source"), 120, (a) => tSource(a.source === "whatsapp" ? "whatsapp" : "manual"), true),
    text("notes", t("notes"), 220, (a) => a.notes ?? "", true),
  ];
  return useTableLayout("appointments", columns);
}

interface Props {
  table: TableController<Appointment>;
  appointments: Appointment[];
  loading: boolean;
  now: Date;
  tz: string;
  today: string;
  canEdit: boolean;
  emptyLabel: string;
  onOpen: (id: string) => void;
  onAction: (action: AppointmentAction, a: Appointment) => void;
}

export function AppointmentList({ table, appointments, loading, now, tz, today, canEdit, emptyLabel, onOpen, onAction }: Props) {
  const t = useTranslations("Appointments");
  return (
    <>
      <DataTable
        className="hidden rounded-2xl shadow-card md:block"
        table={table}
        rows={appointments}
        rowKey={(a) => a.id}
        loading={loading}
        empty={emptyLabel}
        onRowClick={(a) => onOpen(a.id)}
        trailing={
          canEdit
            ? {
                width: 190,
                cell: (a) => <RowActions a={a} now={now} onOpen={onOpen} onAction={onAction} />,
              }
            : undefined
        }
      />
      <div className="md:hidden">
        {appointments.length ? (
          <div className="space-y-5">
            {byDay(appointments, tz).map(([day, rows]) => (
              <section key={day}>
                <h2 className="mb-2 font-sans text-[13.5px] font-semibold text-foreground">
                  {day === today ? t("todayOn", { date: dayName(day) }) : dayName(day)}
                </h2>
                <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card shadow-card">
                  {rows.map((a) => (
                    <li key={a.id}>
                      <button
                        type="button"
                        onClick={() => onOpen(a.id)}
                        className="flex w-full gap-3 px-4 py-3 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                      >
                        <span className="w-[68px] shrink-0 pt-px text-[13px] font-semibold text-foreground tabular-nums">{formatClock(a.starts_at, tz)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-foreground">{patientLabel(a.contact)}</span>
                          <span className="block truncate text-[12.5px] text-muted-foreground">{a.service}</span>
                          {a.doctor ? <span className="block truncate text-[12.5px] text-muted-foreground">{a.doctor.name}</span> : null}
                          {a.token ? <span className="block truncate text-[12px] text-muted-foreground tabular-nums">{a.token}</span> : null}
                        </span>
                        <StatusPill status={a.status} />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <p className="rounded-2xl border border-border bg-card px-5 py-12 text-center text-sm text-muted-foreground shadow-card">
            {loading ? t("loading") : emptyLabel}
          </p>
        )}
      </div>
    </>
  );
}

const dayName = (day: string) => formatDay(day, { weekday: "long", day: "numeric", month: "long" });

function byDay(rows: Appointment[], tz: string): [string, Appointment[]][] {
  const days = new Map<string, Appointment[]>();
  for (const a of rows) {
    const d = localDay(new Date(a.starts_at), tz);
    days.set(d, [...(days.get(d) ?? []), a]);
  }
  return [...days];
}

function RowActions({ a, now, onOpen, onAction }: { a: Appointment; now: Date } & Pick<Props, "onOpen" | "onAction">) {
  const t = useTranslations("Appointments.actions");
  const step = nextStep(a, now);
  const live = a.status === "scheduled" || a.status === "confirmed";
  const rest: AppointmentAction[] = [
    ...(live ? (["reschedule", "changeDoctor"] as const) : []),
    "edit",
    ...(a.status === "scheduled" && step !== "confirm" ? (["confirm"] as const) : []),
    ...(live && step !== "complete" ? (["complete"] as const) : []),
    ...(live ? (["noShow"] as const) : []),
  ];
  return (
    // The row itself opens the appointment; a press in here mustn't.
    <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
      {step ? (
        <Button size="sm" variant="outline" onClick={() => onAction(step, a)}>
          {t(step)}
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="icon-sm" variant="ghost" aria-label={t("more", { patient: patientLabel(a.contact) })} />}>
          <MoreHorizontal />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem onClick={() => onOpen(a.id)}>{t("open")}</DropdownMenuItem>
          {rest.map((action) => (
            <DropdownMenuItem key={action} onClick={() => onAction(action, a)}>
              {t(action)}
            </DropdownMenuItem>
          ))}
          {live ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => onAction("cancel", a)}>
                {t("cancel")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
