"use client";

/**
 * Everything that decides what the Appointments page shows: the view, the
 * day or period, search, the filters, and the status tabs with their
 * counts. The state itself is lib/appointments/filters.ts.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { CalendarDays, ChevronLeft, ChevronRight, List, Search, SlidersHorizontal } from "lucide-react";

import {
  activeFilters,
  onDay,
  periodDays,
  periodOf,
  PERIODS,
  stepPeriod,
  tidyDays,
  type AppointmentFilters,
  type Period,
} from "@/lib/appointments/filters";
import { APPOINTMENT_STATUSES, type AppointmentStatus } from "@/lib/appointments/model";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-time-input";
import { NativeSelect } from "@/components/ui/native-select";

export interface Option {
  id: string;
  name: string;
}

const FOCUS = "outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

export function AppointmentToolbar({
  filters: f,
  today,
  branches,
  staff,
  services,
  counts,
  onChange,
}: {
  filters: AppointmentFilters;
  today: string;
  branches: Option[];
  staff: Option[];
  services: string[];
  /** Bookings per status after every other filter; null while loading. */
  counts: Record<AppointmentStatus, number> | null;
  onChange: (f: AppointmentFilters) => void;
}) {
  const t = useTranslations("Appointments");
  const list = f.view === "list";
  // Phones keep the filters folded away; the button says how many are set.
  const [unfolded, setUnfolded] = useState(false);
  // What's typed, kept here: the URL answers a moment later and without
  // trailing spaces, which would eat letters typed meanwhile.
  const [query, setQuery] = useState(f.q);
  // Emptied from outside (the menu's "Appointments" link): empty the box too.
  const [seen, setSeen] = useState(f.q);
  if (f.q !== seen) {
    setSeen(f.q);
    if (!f.q) setQuery("");
  }
  const clear = () => {
    setQuery("");
    onChange({ ...f, branch: null, staff: null, service: null, source: null, q: "" });
  };
  const active = activeFilters(f);
  const statuses = APPOINTMENT_STATUSES.filter((s) => list || s !== "cancelled");
  const total = counts ? statuses.reduce((n, s) => n + counts[s], 0) : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <div role="group" aria-label={t("view.label")} className="inline-flex rounded-[10px] bg-sunken p-[3px]">
          {(["calendar", "list"] as const).map((v) => {
            const Icon = v === "list" ? List : CalendarDays;
            return (
              <button
                key={v}
                type="button"
                aria-pressed={f.view === v}
                onClick={() => {
                  if (v === f.view) return;
                  // The list opens on the week ahead; the calendar on the list's first day, or today if that's inside it.
                  if (v === "list") onChange({ ...f, view: "list", ...(f.from === today ? periodDays("next7", today) : { from: f.from, to: f.from }) });
                  else onChange(onDay(f, f.from <= today && today <= f.to ? today : f.from));
                }}
                className={cn(
                  "flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[13px] font-semibold transition-colors",
                  FOCUS,
                  f.view === v ? "bg-card text-foreground shadow-card" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="size-4" strokeWidth={1.75} aria-hidden />
                {t(`view.${v}`)}
              </button>
            );
          })}
        </div>

        {list ? (
          <PeriodPicker filters={f} today={today} onChange={onChange} />
        ) : (
          <>
            <DateInput value={f.from} required onChange={(e) => onChange(onDay(f, e.target.value))} aria-label={t("pickDate")} className="h-[38px] w-[150px] text-[13px]" />
            {f.from !== today ? (
              <Button variant="outline" onClick={() => onChange(onDay(f, today))}>
                {t("today")}
              </Button>
            ) : null}
          </>
        )}

        <label className="flex h-[38px] w-full items-center gap-2 rounded-[10px] border border-input bg-card px-3 text-[13.5px] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/20 sm:ml-auto sm:w-[270px]">
          <Search className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              onChange({ ...f, q: e.target.value.trim() });
            }}
            placeholder={t("searchPlaceholder")}
            aria-label={t("searchPlaceholder")}
            className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <Button variant="outline" className="w-full sm:hidden" aria-expanded={unfolded} onClick={() => setUnfolded((v) => !v)}>
          <SlidersHorizontal strokeWidth={1.75} />
          {active ? t("filtersOn", { count: active }) : t("filters")}
        </Button>
      </div>

      <div className={cn("grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center", unfolded ? "grid" : "hidden")}>
        {branches.length > 1 ? (
          <Pick label={t("filterBranch")} all={t("allBranches")} value={f.branch} options={branches} onPick={(branch) => onChange({ ...f, branch, staff: null })} />
        ) : null}
        <Pick
          label={t("filterDoctor")}
          all={t("allDoctors")}
          value={f.staff}
          options={[...staff, { id: "none", name: t("nobodyChosen") }]}
          onPick={(id) => onChange({ ...f, staff: id })}
        />
        <Pick
          label={t("filterService")}
          all={t("allServices")}
          value={f.service}
          options={services.map((s) => ({ id: s, name: s }))}
          onPick={(service) => onChange({ ...f, service })}
        />
        <Pick
          label={t("filterSource")}
          all={t("allSources")}
          value={f.source}
          options={[
            { id: "whatsapp", name: t("source.whatsapp") },
            { id: "manual", name: t("source.manual") },
          ]}
          onPick={(s) => onChange({ ...f, source: s as AppointmentFilters["source"] })}
        />
        {active || f.q ? (
          <Button variant="ghost" size="sm" onClick={clear}>
            {t("clearFilters")}
          </Button>
        ) : null}
      </div>

      <div role="group" aria-label={t("filterStatus")} className="-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
        {([null, ...statuses] as const).map((s) => {
          const on = f.status === s;
          const n = s ? counts?.[s] : total;
          return (
            <button
              key={s ?? "all"}
              type="button"
              aria-pressed={on}
              onClick={() => onChange({ ...f, status: s })}
              className={cn(
                "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium whitespace-nowrap transition-colors",
                FOCUS,
                on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {s ? t(`status.${s}`) : t("allStatuses")}
              {n != null ? <span className={cn("tabular-nums", on ? "opacity-70" : "opacity-80")}>{n}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Pick({ label, all, value, options, onPick }: { label: string; all: string; value: string | null; options: Option[]; onPick: (v: string | null) => void }) {
  // A value that isn't on offer (a service with nothing booked in this period) still shows what's set.
  const known = !value || options.some((o) => o.id === value);
  return (
    <NativeSelect
      aria-label={label}
      value={value ?? ""}
      onChange={(e) => onPick(e.target.value || null)}
      className={cn("h-9 w-full text-[13px] sm:w-auto sm:min-w-[140px]", value && "border-foreground/50 font-semibold")}
    >
      <option value="">{all}</option>
      {known ? null : <option value={value!}>{value}</option>}
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.name}
        </option>
      ))}
    </NativeSelect>
  );
}

function PeriodPicker({ filters: f, today, onChange }: { filters: AppointmentFilters; today: string; onChange: (f: AppointmentFilters) => void }) {
  const t = useTranslations("Appointments");
  const named = periodOf(f, today);
  // "Choose dates" shows the date fields even while they still match a named period.
  const [choosing, setChoosing] = useState(false);
  const custom = choosing || !named;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1">
        <Button variant="outline" size="icon-lg" aria-label={t("prev")} onClick={() => onChange(stepPeriod(f, -1))}>
          <ChevronLeft />
        </Button>
        <NativeSelect
          aria-label={t("period.label")}
          value={custom ? "custom" : named}
          onChange={(e) => {
            const v = e.target.value;
            setChoosing(v === "custom");
            if (v !== "custom") onChange({ ...f, ...periodDays(v as Period, today) });
          }}
          className="h-[38px] min-w-[150px] text-[13px]"
        >
          {PERIODS.map((p) => (
            <option key={p} value={p}>
              {t(`period.${p}`)}
            </option>
          ))}
          <option value="custom">{t("period.custom")}</option>
        </NativeSelect>
        <Button variant="outline" size="icon-lg" aria-label={t("next")} onClick={() => onChange(stepPeriod(f, 1))}>
          <ChevronRight />
        </Button>
      </div>
      {custom ? (
        <div className="flex items-center gap-1.5">
          <DateInput value={f.from} required onChange={(e) => onChange({ ...f, ...tidyDays(e.target.value, f.to < e.target.value ? e.target.value : f.to) })} aria-label={t("period.from")} className="h-[38px] w-[136px] text-[13px]" />
          <DateInput value={f.to} min={f.from} required onChange={(e) => onChange({ ...f, ...tidyDays(f.from, e.target.value) })} aria-label={t("period.to")} className="h-[38px] w-[136px] text-[13px]" />
        </div>
      ) : null}
    </div>
  );
}
