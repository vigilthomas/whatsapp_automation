"use client";

/**
 * "A new version is available — Refresh", shown when the server was
 * updated while this tab was open. Asks /api/version every minute while
 * the tab is visible, and right away when the person comes back to it.
 *
 * It never reloads by itself: that would throw away a half-typed message
 * or form. A failed check (offline, server restarting mid-deploy) is
 * ignored and tried again.
 */
import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { isOtherBuild } from "@/lib/app-version";

const CHECK_EVERY_MS = 60_000;

export function UpdateNotice() {
  const t = useTranslations("UpdateNotice");
  const [outdated, setOutdated] = useState(false);

  useEffect(() => {
    if (outdated) return; // found: nothing left to ask
    let active = true;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (res.ok && isOtherBuild(await res.json()) && active) setOutdated(true);
      } catch {
        // Next round.
      }
    };
    void check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [outdated]);

  if (!outdated) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 border-b border-teal/30 bg-mint px-4 py-2 text-sm text-teal-700"
    >
      <span>{t("message")}</span>
      <Button type="button" size="sm" onClick={() => window.location.reload()}>
        <RefreshCw className="size-4" /> {t("refresh")}
      </Button>
    </div>
  );
}
