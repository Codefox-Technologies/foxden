import { csvCell } from "@codefox/shared/files/csv.ts";
import { db } from "@/lib/db/client";
import { logAccess } from "@/lib/admin/access-log";
import { requireRole } from "@/lib/admin/http";
import { exportRows, scopeIds } from "@/lib/reports/read";
import { reportQuery } from "@/lib/reports/request";
import { OUTBOUND_CSV_HEADER, outboundExportRows } from "@/lib/reports/outbound-read";

export const dynamic = "force-dynamic";

const COLUMNS = ["slotStart", "slotStartLocal", "line", "queue", "slThresholdSeconds", "shortAbandonSeconds", "entered", "answered", "slNum", "slDen",
  "slBound", "slUncertainN", "abandoned", "abandonDen", "abandonBound", "abandonedUncertainN", "short", "timedOut", "rejectedEmpty", "unknownExit",
  "sumWaitAnsweredMs", "answeredWaitN", "sumWaitAbandonedMs", "abandonedWaitN", "longestWaitMs", "longestWaitAtMost", "bounded", "unknown",
  "restated", "held"] as const;
const HEADER = ["slot_start_utc", "slot_start_local", "line", "queue", "sl_threshold_s", "short_abandon_s", "entered", "answered", "sl_num", "sl_den",
  "sl_bound", "sl_uncertain_n", "abandoned", "abandon_den", "abandon_bound", "abandoned_uncertain_n", "short_abandoned", "timed_out", "rejected_empty",
  "unknown_exit", "sum_wait_answered_ms", "answered_wait_n", "sum_wait_abandoned_ms", "abandoned_wait_n", "longest_wait_ms", "longest_wait_at_most",
  "bounded_n", "unknown_n", "restated", "held"];

/** A cell: quoted when it must be, and never read as a formula by a spreadsheet (a label an admin typed could start with `=`). */
const cell = (v: unknown): string => csvCell(v);

/**
 * Plan 02 P4's CSV export, admin only: one row per 15-minute slot × line ×
 * queue × configuration version, every rate as its numerator and
 * denominator columns (MP-3), so any rollup a spreadsheet makes is a sum.
 * `sl_bound` / `abandon_bound` are the report's "at-least" / "at-most" labels
 * and `sl_uncertain_n` + `abandoned_uncertain_n` the counts behind them (a sum
 * of rows is "at least" when either sums above 0); `restated` and `held` are
 * the slot's LF-2 / LF-3 flags; `slot_start_local` is the slot on the
 * centre's clock with its offset.
 * Logged as `report.export` before the bytes are served.
 *
 * Stage 10 P2: `section=outbound` is the outbound report's own file (`outboundExportRows`: one row per day × agent ×
 * campaign × outcome) — a second download rather than rows of another shape in this one, so neither file's columns
 * change under a spreadsheet built on it.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "admin");
  if (user instanceof Response) return user;
  const q = await reportQuery(req, user, scopeIds);
  if (q instanceof Response) return q;
  if (q.section === "outbound") {
    const out = await outboundExportRows(q);
    await logAccess(db, { userId: user.id, action: "report.export", subject: `report:${q.window.from}..${q.window.to} outbound`, req,
      detail: { range: q.window.range, section: "outbound", campaign: q.campaignId ?? null, agent: q.userId ?? null, rows: out.length } });
    const body = [OUTBOUND_CSV_HEADER.join(","), ...out.map(r => r.map(cell).join(","))].join("\r\n") + "\r\n";
    return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
      "content-disposition": `attachment; filename="cape-outbound-${q.window.from}-to-${q.window.to}.csv"` } });
  }
  const rows = await exportRows(q);
  await logAccess(db, { userId: user.id, action: "report.export", subject: `report:${q.window.from}..${q.window.to}`, req,
    detail: { range: q.window.range, line: q.numberId ?? null, queue: q.queueId ?? null, rows: rows.length } });
  const body = [HEADER.join(","), ...rows.map(r => COLUMNS.map(c => cell(r[c])).join(","))].join("\r\n") + "\r\n";
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store",
    "content-disposition": `attachment; filename="cape-report-${q.window.from}-to-${q.window.to}.csv"` } });
}
