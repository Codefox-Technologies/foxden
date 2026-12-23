import { diffDays, type Day } from "@/lib/core/capacity/time";

/** Pure, client-safe; the conflict logic lives in lib/core/capacity/math.ts. */
export interface SlotJob { startDay: Day; endDay: Day; startHour: number | null; endHour: number | null }
export interface GridWindow { mode: "hours" | "days"; from: Day; to: Day; hours: readonly number[] }

/** 0-based, clipped to this window; null when it's outside. */
export function slotSpan(job: SlotJob, w: GridWindow): { col: number; span: number } | null {
  if (job.endDay < w.from || job.startDay > w.to) return null;
  if (w.mode === "days") {
    const col = diffDays(w.from, job.startDay < w.from ? w.from : job.startDay);
    const last = diffDays(w.from, job.endDay > w.to ? w.to : job.endDay);
    return { col, span: last - col + 1 };
  }
  const first = w.hours[0]!;
  const n = w.hours.length;
  const startH = job.startDay < w.from || job.startHour === null ? first : job.startHour;
  const endH = job.endDay > w.to || job.endHour === null ? first + n : job.endHour;
  const col = Math.min(n - 1, Math.max(0, Math.floor(startH) - first));
  const end = Math.min(n, Math.max(col + 1, Math.ceil(endH) - first));
  return { col, span: end - col };
}

/** Each item gets the first lane whose last item ends at or before it starts. */
export function packLanes(items: ReadonlyArray<{ col: number; span: number }>): number[] {
  const order = items.map((x, i) => ({ ...x, i })).sort((a, b) => a.col - b.col || b.span - a.span);
  const laneEnds: number[] = [];
  const out = new Array<number>(items.length);
  for (const it of order) {
    let lane = laneEnds.findIndex((end) => end <= it.col);
    if (lane < 0) lane = laneEnds.push(0) - 1;
    laneEnds[lane] = it.col + it.span;
    out[it.i] = lane;
  }
  return out;
}
