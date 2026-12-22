"use client";

import { useTranslations } from "next-intl";
import { Check, CheckCheck, CircleAlert, UserX } from "lucide-react";

import type { AppointmentStatus } from "@/lib/appointments/model";
import { cn } from "@/lib/utils";

/**
 * How a status looks everywhere an appointment is drawn: amber until
 * confirmed, blue once it is, grey when it's over. Each has its own icon,
 * so it reads without colour too. Some tints are translucent, so they're laid over the card
 * colour to keep the calendar's hour lines from showing through.
 */
export const STATUS_STYLE: Record<AppointmentStatus, string> = {
  scheduled: "border-warn-fg/30 bg-card bg-[linear-gradient(var(--warn-bg),var(--warn-bg))] text-warn-fg",
  confirmed: "border-info-fg/30 bg-card bg-[linear-gradient(var(--info-bg),var(--info-bg))] text-info-fg",
  completed: "border-neutral-fg/20 bg-neutral-bg text-neutral-fg",
  no_show: "border-transparent bg-card bg-[linear-gradient(var(--danger-bg),var(--danger-bg))] text-danger-fg",
  cancelled: "border-border bg-transparent text-muted-foreground line-through",
};

export function StatusIcon({ status, className }: { status: AppointmentStatus; className?: string }) {
  if (status === "scheduled") return <CircleAlert className={cn("size-3 shrink-0", className)} strokeWidth={2.2} aria-hidden />;
  if (status === "confirmed") return <Check className={cn("size-3 shrink-0", className)} strokeWidth={2.5} aria-hidden />;
  if (status === "completed") return <CheckCheck className={cn("size-3 shrink-0", className)} strokeWidth={2.5} aria-hidden />;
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
