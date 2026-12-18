"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Download, Plus } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { useLive, useLoad } from "@/hooks/use-live";
import { daysBetween, staffInView } from "@/lib/appointments/board";
import { loadBoardLeaves, loadBoardStaff, loadClinicSettings } from "@/lib/appointments/board-queries";
import {
  appointmentQuery,
  countStatuses,
  matchesFilters,
  onDay,
  parseAppointmentFilters,
  type AppointmentFilters,
} from "@/lib/appointments/filters";
import { ACTION_STATUS, patientLabel, type Appointment, type AppointmentAction } from "@/lib/appointments/model";
import { resolveScope } from "@/lib/auth/data-scope";
import { scopeOf } from "@/lib/auth/permissions";
import { addDays, localDay, zonedInstant } from "@/lib/booking/slots";
import { loadBookingHours } from "@/lib/dashboard/range-queries";
import type { MasterRecord } from "@/lib/master/entities";
import { downloadCsv, recordsToCsv } from "@/lib/master/csv";
import { createClient } from "@/lib/supabase/client";
import {
  AppointmentDialog,
  draftFromAppointment,
  emptyDraft,
  type AppointmentDraft,
} from "@/components/appointments/appointment-dialog";
import { AppointmentToolbar } from "@/components/appointments/appointment-filters";
import { AppointmentList, useAppointmentTable } from "@/components/appointments/appointment-list";
import { AppointmentView } from "@/components/appointments/appointment-view";
import { DayBoard } from "@/components/appointments/day-board";
import { PageHeading } from "@/components/layout/page-heading";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { exportColumns } from "@/components/ui/data-table";

/** The API answers with at most this many rows. */
const ROW_LIMIT = 1000;

/**
 * Appointments — a calendar of one day (a lane per person) or a list of
 * any period, over the same filters. What's shown lives in the URL
 * (lib/appointments/filters.ts). Opening an appointment shows it in a
 * panel; every change goes through the same actions from there, the list
 * and the calendar. Days and times are the business's timezone.
 */
export default function AppointmentsPage() {
  // useSearchParams() needs a Suspense boundary for the static build.
  return (
    <Suspense fallback={null}>
      <AppointmentsPageInner />
    </Suspense>
  );
}

function AppointmentsPageInner() {
  const t = useTranslations("Appointments");
  const pathname = usePathname();
  const params = useSearchParams();
  const confirm = useConfirm();
  const db = useMemo(() => createClient(), []);
  const { now, refresh } = useLive();
  // Mirrors the API's requirePermission('appointments', …) checks.
  const { user, can, permissions, profileLoading } = useAuth();
  const canCreate = can("appointments", "write");
  const canEdit = can("appointments", "edit");
  const canExport = can("appointments", "export");

  const tz = useLoad("hours", 0, () => loadBookingHours(db)).data?.tz ?? null;
  const today = tz ? localDay(now, tz) : "";

  // ------------------------------------------------ what's shown (URL)
  const filters = useMemo(() => (today ? parseAppointmentFilters(new URLSearchParams(params.toString()), today) : null), [params, today]);
  const openId = params.get("id");
  const go = useCallback(
    (f: AppointmentFilters, id: string | null) => {
      const q = appointmentQuery(f, today, id);
      // Shallow: Next syncs useSearchParams with history.replaceState.
      window.history.replaceState(null, "", q ? `${pathname}?${q}` : pathname);
    },
    [pathname, today],
  );

  // ------------------------------------------------ lists for the filters and the form
  const [doctors, setDoctors] = useState<MasterRecord[]>([]);
  const [branches, setBranches] = useState<MasterRecord[]>([]);
  useEffect(() => {
    const list = (entity: string) =>
      fetch(`/api/master/${entity}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => (Array.isArray(d.records) ? (d.records as MasterRecord[]) : []))
        .catch(() => []);
    void list("doctors").then(setDoctors);
    void list("branches").then(setBranches);
  }, []);

  // ------------------------------------------------ bookings
  const narrowed = !!filters && !!(filters.q || filters.service || filters.source || filters.status);
  const calendar = filters?.view === "calendar";
  // The calendar's strip shows the seven days the chosen one falls in, counted from today.
  const weekFrom = filters && today ? addDays(today, Math.floor(daysBetween(today, filters.from) / 7) * 7) : "";
  const from = calendar ? weekFrom : (filters?.from ?? "");
  const to = calendar ? addDays(weekFrom, 6) : (filters?.to ?? "");
  const bookings = useLoad(tz && from ? `appointments ${from}|${to}|${tz}` : null, now, async () => {
    const p = new URLSearchParams({
      from: zonedInstant(from, 0, tz!).toISOString(),
      to: zonedInstant(addDays(to, 1), 0, tz!).toISOString(),
    });
    const res = await fetch(`/api/appointments?${p}`, { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `${res.status}`);
    return (data.appointments ?? []) as Appointment[];
  });
  const people = useLoad(calendar && !profileLoading ? `people ${weekFrom}` : null, now, async () => {
    const [staff, clinic, me] = await Promise.all([
      loadBoardStaff(db),
      loadClinicSettings(db),
      db.from("profiles").select("branch_id").eq("user_id", user?.id ?? "").maybeSingle(),
    ]);
    const scope = resolveScope(scopeOf(permissions, "appointments"), {
      userId: user?.id ?? "",
      branchId: (me.data as { branch_id?: string | null } | null)?.branch_id ?? null,
    });
    return { staff: staffInView(staff, scope, null), clinic, leaves: await loadBoardLeaves(db, weekFrom, addDays(weekFrom, 6), staff) };
  });

  const matching = useMemo(() => (bookings.data && filters ? bookings.data.filter((a) => matchesFilters(a, filters)) : null), [bookings.data, filters]);
  const shown = useMemo(
    () => matching && (filters?.status ? matching.filter((a) => a.status === filters.status) : matching),
    [matching, filters],
  );
  const counts = useMemo(() => {
    if (!matching || !filters || !tz) return null;
    return countStatuses(calendar ? matching.filter((a) => localDay(new Date(a.starts_at), tz) === filters.from) : matching);
  }, [matching, filters, calendar, tz]);
  const services = useMemo(() => [...new Set((bookings.data ?? []).map((a) => a.service))].sort((a, b) => a.localeCompare(b)), [bookings.data]);
  const lanes = useMemo(
    () =>
      people.data &&
      filters && {
        ...people.data,
        staff: people.data.staff.filter((s) => (!filters.branch || s.branch_id === filters.branch) && (!filters.staff || s.id === filters.staff)),
      },
    [people.data, filters],
  );
  const staffOptions = useMemo(
    () => doctors.filter((d) => !filters?.branch || d.branch_id === filters.branch).map((d) => ({ id: d.id, name: String(d.name) })),
    [doctors, filters],
  );

  // ------------------------------------------------ changing one
  const [draft, setDraft] = useState<AppointmentDraft | null>(null);
  const [mode, setMode] = useState<"edit" | "reschedule" | "changeDoctor">("edit");
  const [asking, setAsking] = useState(false);

  // `/appointments?new=1` (the dashboard's "Add") opens the form.
  const wantsNew = params.get("new") === "1";
  useEffect(() => {
    if (wantsNew) setDraft(emptyDraft());
  }, [wantsNew]);

  const closeForm = () => {
    setDraft(null);
    // Drops `new=1`, so a reload doesn't open the form again.
    if (wantsNew && filters) go(filters, openId);
  };

  const add = (d: AppointmentDraft = emptyDraft()) => {
    setMode("edit");
    setDraft(d);
  };

  const onAction = async (action: AppointmentAction, a: Appointment) => {
    const status = ACTION_STATUS[action];
    if (!status) {
      setMode(action as typeof mode);
      setDraft(draftFromAppointment(a));
      return;
    }
    setAsking(true);
    const ok = await confirm({
      title: t(`confirmStatus.${status}`, { patient: patientLabel(a.contact) }),
      description: t("confirmStatusDesc"),
      tone: status === "cancelled" ? "danger" : "default",
    });
    setAsking(false);
    if (!ok) return;
    try {
      const res = await fetch(`/api/appointments/${a.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error);
      toast.success(t("statusUpdated"));
      refresh();
    } catch (e) {
      toast.error((e as Error).message || t("updateFailed"));
    }
  };

  // One layout for the list and the export: "Export" writes the columns
  // shown in the list, in the same order.
  const table = useAppointmentTable(tz ?? "UTC");
  const exportCsv = () => downloadCsv(`appointments-${from}-${to}.csv`, recordsToCsv(shown ?? [], exportColumns(table)));

  return (
    <div className="flex flex-col gap-5">
      <PageHeading
        actions={
          <>
            {canExport && !calendar && shown?.length ? (
              <Button variant="outline" onClick={exportCsv}>
                <Download className="size-4" strokeWidth={1.75} />
                {t("actions.export")}
              </Button>
            ) : null}
            {canCreate ? (
              <Button onClick={() => add()}>
                <Plus className="size-4" strokeWidth={2.2} />
                {t("actions.add")}
              </Button>
            ) : null}
          </>
        }
      />

      {filters && tz ? (
        <>
          <AppointmentToolbar
            filters={filters}
            today={today}
            branches={branches.map((b) => ({ id: b.id, name: String(b.name) }))}
            staff={staffOptions}
            services={services}
            counts={counts}
            onChange={(f) => go(f, null)}
          />

          {bookings.failed ? (
            <p role="status" className="rounded-xl bg-warn-bg px-4 py-2.5 text-[13px] text-warn-fg">
              {bookings.data ? t("stale") : t("loadFailed")}
            </p>
          ) : null}
          {!calendar && bookings.data && bookings.data.length >= ROW_LIMIT ? (
            <p role="status" className="rounded-xl bg-info-bg px-4 py-2.5 text-[13px] text-info-fg">
              {t("tooMany", { count: ROW_LIMIT })}
            </p>
          ) : null}

          {calendar ? (
            <DayBoard
              appointments={shown}
              people={lanes}
              failed={(bookings.failed && !bookings.data) || (people.failed && !people.data)}
              weekFrom={weekFrom}
              day={filters.from}
              today={today}
              now={now}
              tz={tz}
              partial={narrowed}
              onPickDay={(d) => go(onDay(filters, d), null)}
              onMoveWeek={(by) => go(onDay(filters, addDays(weekFrom, by * 7)), null)}
              onOpen={(id) => go(filters, id)}
              onAdd={
                // Hidden bookings would make a taken time look empty.
                canCreate && !narrowed
                  ? (start, staffId) => {
                      const person = doctors.find((d) => d.id === staffId);
                      add({ ...emptyDraft(start), doctor_id: staffId, branch_id: (person?.branch_id as string | null | undefined) ?? null });
                    }
                  : undefined
              }
            />
          ) : (
            <AppointmentList
              table={table}
              appointments={shown ?? []}
              loading={!bookings.data && !bookings.failed}
              now={now}
              tz={tz}
              today={today}
              canEdit={canEdit}
              emptyLabel={bookings.data?.length ? t("noneMatch") : t("emptyPeriod")}
              onOpen={(id) => go(filters, id)}
              onAction={(action, a) => void onAction(action, a)}
            />
          )}

          <AppointmentView
            id={openId}
            open={!draft && !asking}
            now={now}
            tz={tz}
            canEdit={canEdit}
            onClose={() => go(filters, null)}
            onOpen={(id) => go(filters, id)}
            onAction={(action, a) => void onAction(action, a)}
          />
        </>
      ) : null}

      <AppointmentDialog
        draft={draft}
        mode={mode}
        doctors={doctors}
        branches={branches}
        onClose={closeForm}
        onSaved={() => {
          closeForm();
          refresh();
        }}
      />
    </div>
  );
}
