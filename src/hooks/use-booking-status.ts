"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useConfirm } from "@/components/ui/confirm-dialog";
import type { BoardAppointment } from "@/lib/appointments/board";
import { patientLabel, type AppointmentStatus } from "@/lib/appointments/model";

/** Ask, then change a booking's status. `saving` is the id being saved. */
export function useBookingStatus(onChanged: () => void) {
  const t = useTranslations("Appointments");
  const confirm = useConfirm();
  const [saving, setSaving] = useState<string | null>(null);

  const setStatus = async (a: BoardAppointment, status: AppointmentStatus) => {
    const ok = await confirm({
      title: t(`confirmStatus.${status}`, { patient: patientLabel(a.contact) }),
      description: t("confirmStatusDesc"),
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
      toast.success(t("statusUpdated"));
      onChanged();
    } catch (e) {
      toast.error((e as Error).message || t("updateFailed"));
    } finally {
      setSaving(null);
    }
  };
  return { saving, setStatus };
}
