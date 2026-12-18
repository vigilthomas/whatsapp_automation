"use client";

/**
 * Master → Doctor services: one row per doctor with the services they
 * offer, edited as one tick list. The rows underneath are still one per
 * doctor + service (lib/master/doctor-services.ts), read and written
 * through /api/master/doctor-services like every other master list.
 * A row's notes aren't shown (nothing reads them) and are never changed.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Download, Loader2, Pencil } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { downloadCsv, recordsToCsv } from "@/lib/master/csv";
import {
  leftWithNobody,
  pickOf,
  picksOf,
  planChanges,
  validMinutes,
  type ServiceLink,
  type ServicePick,
  type ServicePicks,
} from "@/lib/master/doctor-services";
import type { MasterRecord } from "@/lib/master/entities";
import { SettingsPanelHead } from "@/components/settings/settings-panel-head";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { DataTable, exportColumns, useTableLayout, type DataColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DurationInput, useDurationLabel } from "@/components/ui/duration-input";

interface Service {
  id: string;
  name: string;
  minutes: number | null;
  active: boolean;
}
interface Doctor {
  id: string;
  name: string;
  active: boolean;
}

async function send(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method,
    cache: "no-store",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : "");
  return data;
}
const list = async (entity: string) => ((await send(`/api/master/${entity}`, "GET")).records ?? []) as MasterRecord[];

async function loadAll() {
  const [doctors, services, links] = await Promise.all([list("doctors"), list("services"), list("doctor-services")]);
  return {
    doctors: doctors.map((d): Doctor => ({ id: d.id, name: String(d.name ?? ""), active: d.is_active !== false })),
    services: services.map(
      (s): Service => ({ id: s.id, name: String(s.name ?? ""), minutes: Number(s.duration_min) || null, active: s.is_active !== false }),
    ),
    links: links.map(
      (l): ServiceLink => ({
        id: l.id,
        doctor_id: String(l.doctor_id),
        service_id: String(l.service_id),
        duration_min: Number(l.duration_min) || null,
        notes: typeof l.notes === "string" ? l.notes : null,
        is_active: l.is_active !== false,
      }),
    ),
  };
}

export function DoctorServicesPanel() {
  const t = useTranslations("Master");
  const td = useTranslations("Master.doctorServices");
  const confirm = useConfirm();
  const durationLabel = useDurationLabel();
  // Mirrors the API: a new service needs Create, everything else Edit.
  const { can } = useAuth();
  const canAdd = can("doctor-services", "write");
  const canEdit = can("doctor-services", "edit");

  const [data, setData] = useState<Awaited<ReturnType<typeof loadAll>> | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<{ doctor: Doctor; picks: ServicePicks } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    () =>
      loadAll().then(
        (d) => {
          setData(d);
          setFailed(false);
        },
        () => setFailed(true),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const doctors = data?.doctors ?? [];
  const links = useMemo(() => data?.links ?? [], [data]);
  const services = useMemo(() => data?.services ?? [], [data]);

  /** A doctor's services in the services' own order, each with their time if it isn't the default. */
  const offered = (doctorId: string) => {
    const picks = picksOf(links, doctorId);
    return services.filter((s) => picks[s.id]).map((s) => ({ ...s, own: picks[s.id].minutes }));
  };
  const nameOf = (id: string) => services.find((s) => s.id === id)?.name ?? "";
  const names = (ids: string[]) => ids.map(nameOf).filter(Boolean).join(", ");

  const chips = (d: Doctor) => {
    const rows = offered(d.id);
    if (!rows.length) return <span className="text-[13px] text-muted-foreground">{td("none")}</span>;
    return (
      <ul className="flex flex-wrap gap-1.5 whitespace-normal">
        {rows.map((s) => (
          <li key={s.id} className="rounded-md bg-muted px-2 py-0.5 text-[13px] text-foreground">
            {s.name}
            {s.own ? <span className="text-muted-foreground"> ({durationLabel(s.own)})</span> : null}
            {s.active ? null : <span className="text-muted-foreground"> ({t("inactive")})</span>}
          </li>
        ))}
      </ul>
    );
  };
  const doctorName = (d: Doctor) => (
    <span className="font-medium text-foreground">
      {d.name}
      {d.active ? null : <span className="font-normal text-muted-foreground"> ({t("inactive")})</span>}
    </span>
  );

  const columns: DataColumn<Doctor>[] = [
    { id: "doctor", header: t("fields.doctor"), hideable: false, width: 220, cell: doctorName, exportValue: (d) => d.name },
    {
      id: "services",
      header: t("entities.services"),
      width: 620,
      cell: chips,
      exportValue: (d) =>
        offered(d.id)
          .map((s) => (s.own ? `${s.name} (${durationLabel(s.own)})` : s.name))
          .join(", "),
    },
  ];
  // Its own id: layouts saved for the old one-row-per-service table don't fit.
  const table = useTableLayout("master.doctor-services.by-doctor", columns);

  const open = (doctor: Doctor) => setDraft({ doctor, picks: picksOf(links, doctor.id) });
  const editable = canAdd || canEdit;
  const empty = failed ? t("loadFailed") : td("noDoctors");

  const save = async () => {
    if (!draft) return;
    const { doctor, picks } = draft;
    const bad = Object.keys(picks).find((id) => !validMinutes(picks[id].minutes));
    if (bad) {
      toast.error(td("badTime", { service: nameOf(bad) }));
      return;
    }
    const plan = planChanges(links, doctor.id, picks);
    if (!plan.add.length && !plan.update.length) {
      setDraft(null);
      return;
    }
    const nobody = leftWithNobody(links, doctor.id, plan.removed);
    const ok = await confirm({
      title: td("confirmTitle", { name: doctor.name }),
      description: (
        <span className="block space-y-1.5">
          {plan.added.length ? <span className="block">{td("adding", { services: names(plan.added) })}</span> : null}
          {plan.removed.length ? <span className="block">{td("removing", { services: names(plan.removed) })}</span> : null}
          {plan.update.some((u) => "duration_min" in u.values) ? <span className="block">{td("details")}</span> : null}
          {names(nobody) ? (
            <span className="block font-medium text-warn-fg">{td("nobodyLeft", { services: names(nobody), count: nobody.length })}</span>
          ) : null}
        </span>
      ),
      confirmLabel: t("saveChanges"),
    });
    if (!ok) return;
    setSaving(true);
    try {
      if (plan.add.length) await send("/api/master/doctor-services", "POST", { doctor_id: doctor.id, service_ids: plan.add });
      for (const u of plan.update) await send(`/api/master/doctor-services/${u.id}`, "PATCH", u.values);
      toast.success(td("saved", { name: doctor.name }));
      setDraft(null);
    } catch (e) {
      // The form stays open: after the reload below, saving again sends only what's still missing.
      toast.error((e as Error).message || t("saveFailed"));
    } finally {
      await load();
      setSaving(false);
    }
  };

  return (
    <div>
      <SettingsPanelHead
        title={t("entities.doctorServices")}
        action={
          can("doctor-services", "export") && doctors.length ? (
            <Button
              variant="outline"
              onClick={() => downloadCsv("doctor-services.csv", recordsToCsv(doctors, exportColumns(table)))}
            >
              <Download className="h-4 w-4" />
              {t("export")}
            </Button>
          ) : null
        }
      />
      {failed && data ? <p className="mb-3 rounded-xl bg-warn-bg px-4 py-2.5 text-[13px] text-warn-fg">{t("loadFailed")}</p> : null}

      <DataTable
        className="hidden md:block"
        table={table}
        rows={doctors}
        rowKey={(d) => d.id}
        loading={!data && !failed}
        empty={empty}
        onRowClick={editable ? open : undefined}
        trailing={
          editable
            ? {
                width: 110,
                cell: (d) => (
                  <div className="flex justify-end" onClick={(e) => e.stopPropagation()}>
                    <Button variant="outline" size="sm" onClick={() => open(d)} aria-label={td("editTitle", { name: d.name })}>
                      <Pencil /> {t("edit")}
                    </Button>
                  </div>
                ),
              }
            : undefined
        }
      />
      <div className="space-y-3 md:hidden">
        {doctors.map((d) => (
          <section key={d.id} className="rounded-2xl border border-border bg-card p-4 shadow-card">
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <h2 className="min-w-0 truncate font-sans text-[15px]">{doctorName(d)}</h2>
              {editable ? (
                <Button variant="outline" size="sm" onClick={() => open(d)} aria-label={td("editTitle", { name: d.name })}>
                  <Pencil /> {t("edit")}
                </Button>
              ) : null}
            </div>
            {chips(d)}
          </section>
        ))}
        {!doctors.length ? (
          <p className="rounded-2xl border border-border bg-card px-5 py-12 text-center text-sm text-muted-foreground">
            {data || failed ? empty : td("loading")}
          </p>
        ) : null}
      </div>

      <Dialog open={!!draft} onOpenChange={(o) => !o && !saving && setDraft(null)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>{draft ? td("editTitle", { name: draft.doctor.name }) : ""}</DialogTitle>
            <DialogDescription>{td("hint")}</DialogDescription>
          </DialogHeader>
          {draft ? (
            <form
              className="grid gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <TickList
                services={services}
                links={links.filter((l) => l.doctor_id === draft.doctor.id)}
                picks={draft.picks}
                canAdd={canAdd}
                canEdit={canEdit}
                onChange={(picks) => setDraft({ ...draft, picks })}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(null)} disabled={saving}>
                  {t("cancel")}
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {t("saveChanges")}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TickList({
  services,
  links,
  picks,
  canAdd,
  canEdit,
  onChange,
}: {
  services: Service[];
  /** This doctor's rows, switched-off ones included. */
  links: ServiceLink[];
  picks: ServicePicks;
  canAdd: boolean;
  canEdit: boolean;
  onChange: (picks: ServicePicks) => void;
}) {
  const t = useTranslations("Master");
  const td = useTranslations("Master.doctorServices");
  const durationLabel = useDurationLabel();
  const linkOf = (id: string) => links.find((l) => l.service_id === id);
  // A switched-off service is only listed while the doctor still has it.
  const shown = services.filter((s) => s.active || linkOf(s.id)?.is_active);
  const set = (id: string, pick: ServicePick) => onChange({ ...picks, [id]: pick });
  const toggle = (id: string, on: boolean) => {
    if (on) return set(id, pickOf(linkOf(id)));
    const rest = { ...picks };
    delete rest[id];
    onChange(rest);
  };
  if (!shown.length) return <p className="text-sm text-muted-foreground">{t("noOptions")}</p>;

  return (
    <ul className="max-h-[52vh] divide-y divide-border overflow-y-auto rounded-xl border border-border">
      {shown.map((s) => {
        const pick = picks[s.id];
        const link = linkOf(s.id);
        const canToggle = link ? canEdit : canAdd;
        const canTime = link ? canEdit : canAdd;
        return (
          <li key={s.id} className="px-3.5 py-2.5">
            <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-sm text-foreground">
                <Checkbox checked={!!pick} disabled={!canToggle} onCheckedChange={(on) => toggle(s.id, !!on)} />
                <span>
                  {s.name}
                  {s.active ? null : <span className="text-muted-foreground"> ({t("inactive")})</span>}
                </span>
              </label>
              {!pick || pick.minutes === null ? (
                <span className="flex items-center gap-2 text-[13px] text-muted-foreground">
                  {s.minutes ? durationLabel(s.minutes) : null}
                  {pick && canTime ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={td("changeTimeFor", { service: s.name })}
                      onClick={() => set(s.id, { ...pick, minutes: s.minutes ?? 30 })}
                    >
                      {td("changeTime")}
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </div>
            {pick && pick.minutes !== null ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 pl-[26px]">
                <DurationInput value={pick.minutes} disabled={!canTime} onChange={(minutes) => set(s.id, { ...pick, minutes })} />
                {canTime ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => set(s.id, { ...pick, minutes: null })}>
                    {s.minutes ? td("useDefault", { time: durationLabel(s.minutes) }) : td("useDefaultPlain")}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
