"use client";

/**
 * "Action needed": unconfirmed bookings, finished ones nobody closed, and
 * chats waiting for a person, each with its action beside it. Which ones
 * qualify is decided in lib/dashboard/attention.ts.
 */
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { patientLabel, type AppointmentStatus } from "@/lib/appointments/model";
import { addDays, localDay } from "@/lib/booking/slots";
import type { WaitingChat } from "@/lib/dashboard/attention";
import { formatClock, formatDay, type BoardAppointment } from "@/lib/appointments/board";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { CARD } from "./numbers";
import { Skeleton } from "./skeleton";

const SHOWN = 4;

export function AttentionList({
  bookings,
  chats,
  now,
  tz,
  canEdit,
  onChanged,
}: {
  /** undefined = this viewer doesn't get them; null = loading. */
  bookings: { confirm: BoardAppointment[]; close: BoardAppointment[] } | null | "failed" | undefined;
  chats: WaitingChat[] | null | "failed" | undefined;
  now: Date;
  tz: string;
  canEdit: boolean;
  onChanged: () => void;
}) {
  const t = useTranslations("Dashboard.todo");
  const ta = useTranslations("Appointments");
  const confirm = useConfirm();
  const [saving, setSaving] = useState<string | null>(null);
  const today = localDay(now, tz);

  const setStatus = async (a: BoardAppointment, status: AppointmentStatus) => {
    const ok = await confirm({
      title: ta(`confirmStatus.${status}`, { patient: patientLabel(a.contact) }),
      description: ta("confirmStatusDesc"),
    });
    if (!ok) return;
    setSaving(a.id);
    try {
      const res = await fetch(`/api/appointments/${a.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      toast.success(ta("statusUpdated"));
      onChanged();
    } catch (e) {
      toast.error((e as Error).message || ta("updateFailed"));
    } finally {
      setSaving(null);
    }
  };

  /** "Today, 5:00 pm with Dr. Arjun" */
  const when = (a: BoardAppointment) => {
    const d = localDay(new Date(a.starts_at), tz);
    const day =
      d === today
        ? t("today")
        : d === addDays(today, 1)
          ? t("tomorrow")
          : d === addDays(today, -1)
            ? t("yesterday")
            : formatDay(d, { weekday: "short", day: "numeric", month: "short" });
    const at = { day, time: formatClock(a.starts_at, tz) };
    return a.doctor ? t("whenWith", { ...at, name: a.doctor.name }) : t("when", at);
  };

  const loading = bookings === null || chats === null;
  const failed = bookings === "failed" || chats === "failed";
  const b = bookings && bookings !== "failed" ? bookings : { confirm: [], close: [] };
  const c = chats && chats !== "failed" ? chats : [];
  const count = b.confirm.length + b.close.length + c.length;

  return (
    <section aria-labelledby="todo-title" className={cn(CARD, "min-w-0 p-5")}>
      <h2 id="todo-title" className="font-sans text-[15px] font-semibold text-foreground">
        {t("title")}
      </h2>
      {loading && !count ? (
        <div className="mt-4 space-y-3" aria-busy="true">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-11 w-full" />
        </div>
      ) : null}
      {failed ? <p className="mt-3 text-sm text-muted-foreground">{t("loadFailed")}</p> : null}
      {!loading && !failed && !count ? <p className="mt-3 max-w-[46ch] text-sm text-muted-foreground">{t("nothing")}</p> : null}

      <div className="mt-4 space-y-6 empty:hidden">
        <Group title={t("confirm", { count: b.confirm.length })} items={b.confirm}>
          {(a) => (
            <Row key={a.id} href={`/appointments?from=${localDay(new Date(a.starts_at), tz)}&id=${a.id}`} name={patientLabel(a.contact)} detail={when(a)}>
              {canEdit ? (
                <Button size="sm" variant="outline" disabled={saving === a.id} onClick={() => void setStatus(a, "confirmed")}>
                  {t("doConfirm")}
                </Button>
              ) : null}
            </Row>
          )}
        </Group>
        <Group title={t("close", { count: b.close.length })} items={b.close}>
          {(a) => (
            <Row key={a.id} href={`/appointments?from=${localDay(new Date(a.starts_at), tz)}&id=${a.id}`} name={patientLabel(a.contact)} detail={when(a)}>
              {canEdit ? (
                <>
                  <Button size="sm" variant="outline" disabled={saving === a.id} onClick={() => void setStatus(a, "completed")}>
                    {ta("status.completed")}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={saving === a.id} onClick={() => void setStatus(a, "no_show")}>
                    {ta("status.no_show")}
                  </Button>
                </>
              ) : null}
            </Row>
          )}
        </Group>
        <Group title={t("chats", { count: c.length })} items={c}>
          {(chat) => (
            <Row key={chat.id} href={`/inbox?c=${chat.id}`} name={chat.name} detail={chat.text ?? t("unread", { count: chat.unread })}>
              <Button size="sm" variant="outline" render={<Link href={`/inbox?c=${chat.id}`} />}>
                {t("openChat")}
              </Button>
            </Row>
          )}
        </Group>
      </div>
    </section>
  );
}

function Group<I>({ title, items, children }: { title: string; items: I[]; children: (item: I) => ReactNode }) {
  const t = useTranslations("Dashboard.todo");
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  return (
    <div>
      <h3 className="pb-1 font-sans text-[13px] font-medium text-muted-foreground">{title}</h3>
      <ul className="divide-y divide-border border-t border-border">{(all ? items : items.slice(0, SHOWN)).map(children)}</ul>
      {items.length > SHOWN ? (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="mt-2 rounded text-[13px] font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {all ? t("showFewer") : t("showAll", { count: items.length })}
        </button>
      ) : null}
    </div>
  );
}

function Row({ name, detail, href, children }: { name: string; detail: string; href: string; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
      <div className="min-w-[150px] flex-1">
        <Link
          href={href}
          className="block truncate rounded text-sm font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {name}
        </Link>
        <p className="line-clamp-2 text-[12.5px] text-muted-foreground">{detail}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">{children}</div>
    </li>
  );
}
