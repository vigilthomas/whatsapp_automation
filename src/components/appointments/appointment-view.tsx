"use client";

/**
 * One appointment, in a panel over the calendar or the list: everything
 * about it, what can be done with it, and the same person's other visits.
 * It loads the appointment by id, so a link (`/appointments?id=…`) opens
 * it whatever the page is filtered to.
 */
import { useMemo } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { MessageSquare, Phone } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { useLoad } from "@/hooks/use-live";
import { formatClock, formatDay } from "@/lib/appointments/board";
import { nextStep } from "@/lib/appointments/filters";
import { patientLabel, type Appointment, type AppointmentAction } from "@/lib/appointments/model";
import { avatarColor, initialsOf } from "@/lib/avatar";
import { localDay } from "@/lib/booking/slots";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { useDurationLabel } from "@/components/ui/duration-input";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/dashboard/skeleton";
import { StatusPill } from "./status";

/** Other visits shown before "and 3 more". */
const VISITS = 6;

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status}`);
  return (await res.json()) as T;
}

export function AppointmentView({
  id,
  open,
  now,
  tz,
  canEdit,
  onClose,
  onOpen,
  onAction,
}: {
  id: string | null;
  /** False while a form or a question about it is on top. */
  open: boolean;
  now: Date;
  tz: string;
  canEdit: boolean;
  onClose: () => void;
  onOpen: (id: string) => void;
  onAction: (action: AppointmentAction, a: Appointment) => void;
}) {
  const t = useTranslations("Appointments.details");
  const { can } = useAuth();
  const db = useMemo(() => createClient(), []);
  const { data: a, failed } = useLoad(id && `appointment ${id}`, now, async () =>
    (await getJson<{ appointment: Appointment }>(`/api/appointments/${id}`)).appointment,
  );
  const contact = a?.contact_id ?? null;
  const visits = useLoad(contact && `visits ${contact}`, now, async () =>
    (await getJson<{ appointments: Appointment[] }>(`/api/appointments?contact_id=${contact}`)).appointments,
  );
  const chat = useLoad(contact && can("inbox", "read") ? `chat ${contact}` : null, 0, async () => {
    const { data, error } = await db
      .from("conversations")
      .select("id")
      .eq("contact_id", contact)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(1);
    if (error) throw error;
    return (data?.[0] as { id: string } | undefined)?.id ?? null;
  });

  return (
    <Sheet open={open && !!id} onOpenChange={(v) => !v && onClose()}>
      <SheetContent className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-[440px]">
        {a ? (
          <Details
            a={a}
            visits={visits.data}
            chatId={chat.data}
            now={now}
            tz={tz}
            canEdit={canEdit}
            onOpen={onOpen}
            onAction={onAction}
          />
        ) : (
          <div className="space-y-4 p-6" aria-busy={!failed}>
            <SheetTitle className={failed ? undefined : "sr-only"}>{failed ? t("notFound") : t("loading")}</SheetTitle>
            <SheetDescription className={failed ? undefined : "sr-only"}>{failed ? t("notFoundHint") : t("loading")}</SheetDescription>
            {failed ? null : [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10 w-full" />)}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Details({
  a,
  visits,
  chatId,
  now,
  tz,
  canEdit,
  onOpen,
  onAction,
}: {
  a: Appointment;
  visits: Appointment[] | null;
  chatId: string | null;
  now: Date;
  tz: string;
  canEdit: boolean;
  onOpen: (id: string) => void;
  onAction: (action: AppointmentAction, a: Appointment) => void;
}) {
  const t = useTranslations("Appointments.details");
  const ta = useTranslations("Appointments.actions");
  const durationLabel = useDurationLabel();
  const name = patientLabel(a.contact);
  const phone = a.contact?.phone ?? "";
  const day = (iso: string, o: Intl.DateTimeFormatOptions) => formatDay(localDay(new Date(iso), tz), o);
  const minutes = (Date.parse(a.ends_at) - Date.parse(a.starts_at)) / 60_000;

  const step = canEdit ? nextStep(a, now) : null;
  const over = Date.parse(a.ends_at) <= now.getTime();
  const live = a.status === "scheduled" || a.status === "confirmed";
  const others = (visits ?? []).filter((v) => v.id !== a.id);
  const done = others.filter((v) => v.status === "completed").length;
  const missed = others.filter((v) => v.status === "no_show").length;

  const rows: [string, React.ReactNode][] = [
    ...(a.token ? ([[t("token"), <span key="token" className="font-semibold tabular-nums">{a.token}</span>]] as [string, React.ReactNode][]) : []),
    [t("service"), a.service],
    [t("staff"), a.doctor?.name ?? t("nobodyChosen")],
    [t("branch"), a.branch?.name ?? t("noBranch")],
    [t("booked"), t(a.source === "whatsapp" ? "bookedWhatsApp" : "bookedDesk", { date: day(a.created_at, { day: "numeric", month: "long" }) })],
  ];

  return (
    <>
      <header className="border-b border-border p-6 pr-14">
        <div className="flex items-center gap-3.5">
          <span
            className="flex size-11 shrink-0 items-center justify-center rounded-full text-[15px] font-semibold text-white"
            style={{ background: avatarColor(a.contact_id) }}
            aria-hidden
          >
            {initialsOf(name)}
          </span>
          <div className="min-w-0">
            <SheetTitle className="truncate text-[18px] leading-6 font-semibold">{name}</SheetTitle>
            {a.contact?.name && phone ? <p className="truncate text-[13px] text-muted-foreground">{phone}</p> : null}
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2 empty:hidden">
          {chatId ? (
            <Button size="sm" variant="outline" render={<Link href={`/inbox?c=${chatId}`} />}>
              <MessageSquare strokeWidth={1.75} /> {t("openChat")}
            </Button>
          ) : null}
          {phone ? (
            <Button size="sm" variant="outline" render={<a href={`tel:${phone.replace(/[^\d+]/g, "")}`} />}>
              <Phone strokeWidth={1.75} /> {t("call")}
            </Button>
          ) : null}
        </div>
      </header>

      <section className="p-6">
        <div className="flex items-start justify-between gap-3">
          <SheetDescription className="text-foreground">
            <span className="block font-heading text-[17px] leading-6 font-semibold">
              {day(a.starts_at, { weekday: "long", day: "numeric", month: "long" })}
            </span>
            <span className="block text-[14px] text-muted-foreground">
              {t("time", { from: formatClock(a.starts_at, tz), to: formatClock(a.ends_at, tz), duration: durationLabel(minutes) })}
            </span>
          </SheetDescription>
          <StatusPill status={a.status} />
        </div>

        <dl className="mt-5 space-y-2.5 text-[14px]">
          {rows.map(([label, value]) => (
            <div key={label} className="flex gap-4">
              <dt className="w-[104px] shrink-0 text-muted-foreground">{label}</dt>
              <dd className="min-w-0 break-words text-foreground">{value}</dd>
            </div>
          ))}
        </dl>
        {a.notes ? <p className="mt-4 rounded-xl bg-sunken px-4 py-3 text-[14px] whitespace-pre-wrap text-foreground">{a.notes}</p> : null}

        {canEdit ? (
          <div className="mt-6 space-y-2">
            {step ? (
              <Button className="w-full" onClick={() => onAction(step, a)}>
                {ta(step)}
              </Button>
            ) : null}
            <div className="grid grid-cols-2 gap-2">
              {live && over ? (
                <Button variant="outline" onClick={() => onAction("noShow", a)}>
                  {ta("noShow")}
                </Button>
              ) : null}
              {/* A closed or cancelled one would keep its status on a new date; "Edit" changes both. */}
              {live ? (
                <Button variant="outline" onClick={() => onAction("reschedule", a)}>
                  {ta("reschedule")}
                </Button>
              ) : null}
              {live && !over ? (
                <Button variant="outline" onClick={() => onAction("changeDoctor", a)}>
                  {ta("changeDoctor")}
                </Button>
              ) : null}
              <Button variant="outline" onClick={() => onAction("edit", a)}>
                {ta("edit")}
              </Button>
              {live ? (
                <Button variant="destructive" className={over ? "col-span-2" : undefined} onClick={() => onAction("cancel", a)}>
                  {t("cancelBooking")}
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
      </section>

      {visits ? (
        <section className="border-t border-border p-6">
          <h3 className="font-sans text-[14px] font-semibold text-foreground">{t("otherVisits")}</h3>
          <p className="mt-0.5 text-[13px] text-muted-foreground">
            {others.length ? t("visitSummary", { done, missed }) : t("firstVisit")}
          </p>
          {others.length ? (
            <ul className="mt-3 divide-y divide-border border-t border-border">
              {others.slice(0, VISITS).map((v) => (
                <li key={v.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(v.id)}
                    className="flex w-full items-center gap-3 py-2.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13.5px] font-medium text-foreground">{v.service}</span>
                      <span className="block truncate text-[12.5px] text-muted-foreground">
                        {day(v.starts_at, { day: "numeric", month: "short", year: "numeric" })}
                      </span>
                    </span>
                    <StatusPill status={v.status} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {others.length > VISITS ? <p className="mt-2 text-[12.5px] text-muted-foreground">{t("moreVisits", { count: others.length - VISITS })}</p> : null}
        </section>
      ) : null}
    </>
  );
}
