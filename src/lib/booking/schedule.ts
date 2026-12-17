// ============================================================
// Dynamic appointment times — pure, no I/O, no time zones.
//
// Works in minutes from the start of one day, so the booking assistant
// (clinic time zone) and the staff appointment form (browser time) share
// the same rules:
//
//   - A day with no bookings is a plain grid: opening time, then every
//     `gapMin` (Settings → Clinic, "Time between appointments").
//   - Every appointment keeps half its service's buffer free before it
//     and half after it. Two back-to-back visits are therefore one full
//     buffer apart (half of each).
//   - Once something is booked, times follow it: the first one after a
//     booking is right after it ends (plus the buffers, rounded up to 5
//     minutes), and stepping carries on from there. With a 45 min visit at
//     9:00 and no buffer: 9:45, then 10:15, 10:45…
//   - The free stretch before a booking also offers the time that ends just
//     before it, and drops times that would strand a gap too short for any
//     service (`minUseMin`), so the doctor's day isn't left with holes.
// ============================================================

export interface Block {
  /** Minutes from midnight. */
  start: number;
  end: number;
  /** Buffer of the booked service (half before, half after). */
  bufferMin: number;
}

export interface StartsInput {
  /** Opening and closing time, minutes from midnight. */
  open: number;
  close: number;
  /** Length and buffer of the service being booked. */
  durationMin: number;
  bufferMin: number;
  /** Step between offered times when nothing is in the way. */
  gapMin: number;
  /** Existing bookings for this doctor on this day. */
  blocks: readonly Block[];
  /** Nothing before this minute is offered (now + notice). */
  earliest?: number;
  /**
   * Shortest visit worth keeping a gap for: the smallest service length plus
   * its buffer. Defaults to the service being booked.
   */
  minUseMin?: number;
}

/** Times after or before a booking land on a round 5 minutes (10:58 → 11:00). */
const ROUND_MIN = 5;

/** Length plus buffer of the shortest service, for `minUseMin`. */
export function shortestVisit(services: readonly { duration_min: number; buffer_min?: number }[]): number | undefined {
  const needs = services.map((s) => s.duration_min + (s.buffer_min ?? 0)).filter((n) => n > 0);
  return needs.length ? Math.min(...needs) : undefined;
}

/** The start times (minutes from midnight) free for one doctor on one day. */
export function dynamicStarts({
  open,
  close,
  durationMin,
  bufferMin,
  gapMin,
  blocks,
  earliest = -Infinity,
  minUseMin = durationMin + bufferMin,
}: StartsInput): number[] {
  const half = bufferMin / 2;
  const gap = Math.max(5, gapMin);
  const reserved = blocks
    .map((b) => ({ s: b.start - b.bufferMin / 2, e: b.end + b.bufferMin / 2 }))
    // Bookings outside opening hours don't shape the day.
    .filter((r) => r.e > open - half && r.s < close + half)
    .sort((a, b) => a.s - b.s);

  const out: number[] = [];
  /** Offer the free stretch whose first possible start is `first`, up to `next` (a booking) or closing. */
  const fill = (first: number, next: number | null) => {
    const last = Math.min(close - durationMin, next === null ? Infinity : next - half - durationMin);
    if (first > last) return;
    const found = new Set<number>();
    for (let m = first; m <= last; m += gap) found.add(m);
    if (reserved.length > 0) {
      // Time already gone can't be wasted.
      const strands = (minutes: number) => minutes > 0 && minutes < minUseMin;
      const lead = (m: number) => (first < earliest ? 0 : m - first);
      // Ending right before the next booking.
      const snug = next === null ? null : Math.floor(last / ROUND_MIN) * ROUND_MIN;
      for (const m of found) {
        if (m !== first && (strands(lead(m)) || (next !== null && strands(last - m)))) found.delete(m);
      }
      if (snug !== null && snug > first && !strands(lead(snug))) found.add(snug);
    }
    out.push(...[...found].filter((m) => m >= earliest).sort((a, b) => a - b));
  };

  let first = open;
  for (const r of reserved) {
    fill(first, r.s);
    first = Math.max(first, Math.ceil((r.e + half) / ROUND_MIN) * ROUND_MIN);
  }
  fill(first, null);
  return out;
}

/** "HH:MM" for minutes from midnight. */
export function hhmm(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
