"use client";

import { useTranslations } from "next-intl";

import type { BookingColumn } from "@/lib/dashboard/metrics";
import { cn } from "@/lib/utils";

/**
 * Bookings per day (week, month, or hour) as stacked columns: taken at the
 * desk at the foot, through WhatsApp on top. Screen readers get a table.
 *
 * The two colours were checked together for colour blindness on the light
 * and the dark ground, so they don't follow the branding colour.
 */
const SERIES = [
  { key: "whatsapp", color: "var(--series-1)" },
  { key: "desk", color: "var(--series-2)" },
] as const;

/** A round, even number at or above `n`, so its half is whole too. */
function scaleTop(n: number): number {
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, n)));
  return [2, 4, 6, 8, 10, 20].map((m) => m * unit).find((m) => m >= n) ?? n;
}

export function BookingsChart({ columns }: { columns: BookingColumn[] }) {
  const t = useTranslations("Dashboard.numbers");
  const most = Math.max(0, ...columns.map((c) => c.whatsapp + c.desk));
  const top = scaleTop(most);
  // As many dates under the columns as fit without touching.
  const every = Math.max(1, Math.ceil(columns.length / 7));
  return (
    <figure className="relative">
      <figcaption className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1">
        <h2 className="text-[17px] font-bold tracking-[-0.01em] text-foreground">{t("bookings-line")}</h2>
        <span className="text-muted-foreground flex gap-4 text-[12.5px]">
          {SERIES.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className="size-2.5 rounded-[3px]" style={{ background: s.color }} aria-hidden />
              {t(s.key)}
            </span>
          ))}
        </span>
      </figcaption>
      {!most ? (
        <p className="text-muted-foreground py-20 text-center text-sm">{t("nothingBooked")}</p>
      ) : (
        <>
          <div className="mt-5 flex gap-2.5" aria-hidden>
            <div className="text-muted-foreground relative h-[210px] w-6 shrink-0 text-right text-[11.5px] tabular-nums">
              {[top, top / 2, 0].map((v) => (
                <span key={v} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - v / top) * 100}%` }}>
                  {v}
                </span>
              ))}
            </div>
            <div className="min-w-0 flex-1">
              <div className="relative h-[210px]">
                {[0, 50, 100].map((y) => (
                  <span key={y} className="bg-border absolute inset-x-0 h-px" style={{ top: `${y}%` }} />
                ))}
                <div className="absolute inset-0 flex">
                  {columns.map((c, i) => (
                    <Column key={c.key} column={c} top={top} side={i < columns.length / 2 ? "left" : "right"} />
                  ))}
                </div>
              </div>
              <div className="relative mt-2 h-4">
                {columns.map((c, i) =>
                  i % every === 0 ? (
                    <span
                      key={c.key}
                      className="text-muted-foreground absolute -translate-x-1/2 text-[11.5px] whitespace-nowrap"
                      style={{ left: `${((i + 0.5) / columns.length) * 100}%` }}
                    >
                      {c.label}
                    </span>
                  ) : null
                )}
              </div>
            </div>
          </div>
          {/* Hidden by a wrapper: a table ignores sr-only's height. */}
          <div className="sr-only">
            <table>
              <caption>{t("bookings-line")}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("date")}</th>
                  <th scope="col">{t("whatsapp")}</th>
                  <th scope="col">{t("desk")}</th>
                </tr>
              </thead>
              <tbody>
                {columns.map((c) => (
                  <tr key={c.key}>
                    <th scope="row">{c.label}</th>
                    <td>{c.whatsapp}</td>
                    <td>{c.desk}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </figure>
  );
}

function Column({ column, top, side }: { column: BookingColumn; top: number; side: "left" | "right" }) {
  const t = useTranslations("Dashboard.numbers");
  const parts = SERIES.filter((s) => column[s.key] > 0);
  return (
    <div className="group hover:bg-foreground/[0.04] relative flex h-full min-w-0 flex-1 justify-center px-px">
      <div className="flex h-full w-full max-w-[22px] flex-col justify-end">
        {parts.map((s, i) => (
          <span
            key={s.key}
            className={cn("w-full shrink-0 bg-clip-content", i === 0 ? "rounded-t-[4px]" : "pt-0.5")}
            style={{ height: `${(column[s.key] / top) * 100}%`, backgroundColor: s.color }}
          />
        ))}
      </div>
      <div
        className={cn(
          "border-border bg-popover text-popover-foreground shadow-float pointer-events-none absolute top-1 z-10 hidden w-max rounded-lg border px-3 py-2 text-[12.5px] group-hover:block",
          side === "left" ? "left-full ml-1" : "right-full mr-1"
        )}
      >
        <p className="font-semibold">{column.label}</p>
        {SERIES.map((s) => (
          <p key={s.key} className="flex items-center gap-1.5">
            <span className="size-2 rounded-[2px]" style={{ background: s.color }} />
            <span className="text-muted-foreground">{t(s.key)}</span>
            <span className="ml-auto pl-3 font-semibold tabular-nums">{column[s.key]}</span>
          </p>
        ))}
      </div>
    </div>
  );
}
