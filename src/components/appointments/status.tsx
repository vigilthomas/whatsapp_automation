"use client";

import { useTranslations } from "next-intl";
import { Check, UserX } from "lucide-react";

import type { AppointmentStatus } from "@/lib/appointments/model";
import { cn } from "@/lib/utils";

/**
 * How a status looks everywhere an appointment is drawn: hollow until
 * confirmed, filled once it is, quiet when it's over. It reads without
 * colour too. Some tints are translucent, so they're laid over the card
 * colour to keep the calendar's hour lines from showing through.
 */
export const STATUS_STYLE: Record<AppointmentStatus, string> = {
  scheduled: "border-dashed border-foreground/45 bg-card text-foreground",
  confirmed: "border-ring/45 bg-card bg-[linear-gradient(var(--primary-soft),var(--primary-soft))] text-foreground",
  completed: "border-transparent bg-neutral-bg text-neutral-fg",
  no_show: "border-transparent bg-card bg-[linear-gradient(var(--danger-bg),var(--danger-bg))] text-danger-fg",
  cancelled: "border-border bg-transparent text-muted-foreground line-through",
};

export function StatusIcon({ status, className }: { status: AppointmentStatus; className?: string }) {
  if (status === "completed") return <Check className={cn("size-3 shrink-0", className)} strokeWidth={2.5} aria-hidden />;
  if (status === "no_show") return <UserX className={cn("size-3 shrink-0", className)} strokeWidth={2.2} aria-hidden />;
  return null;
}

export function StatusPill({ status, className }: { status: AppointmentStatus; className?: string }) {
  const t = useTranslations("Appointments.status");
  return (
    <span
      className={cn(
        "inline-flex h-6 w-fit shrink-0 items-center gap-1 rounded-md border px-2 text-[12px] font-medium whitespace-nowrap",
        STATUS_STYLE[status],
        className,
      )}
    >
      <StatusIcon status={status} />
      {t(status)}
    </span>
  );
}
