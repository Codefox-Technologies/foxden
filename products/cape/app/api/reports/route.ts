import { and, desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accessLog } from "@/lib/db/schema/admin";
import { logAccess } from "@/lib/admin/access-log";
import { json, requireRole } from "@/lib/admin/http";
import { readReport, scopeIds, type ReportQuery } from "@/lib/reports/read";
import { reportQuery } from "@/lib/reports/request";
import { OUTBOUND_INLINE_DAYS, readOutbound } from "@/lib/reports/outbound-read";

export const dynamic = "force-dynamic";

/** A view unchanged since its last `report.view` row is logged again after this long. */
export const REPORT_VIEW_RELOG_MS = 60 * 60_000;

/**
 * Plan 02 P3: the reports API — figures for the centre's queues and lines over
 * today (lead and admin), this week or a custom range (admin), from the
 * projector's buckets (`lib/reports/read.ts`). Every rate comes with its
 * numerator and denominator, n/a is null, failures are "not measured", and
 * the projector's lag says how fresh it is.
 *
 * Logged as `report.view` once per view, not once per read (review 4a M9): a
 * read is logged when the viewer's view — the dates, line and queue, all in
 * the row's subject — differs from their last `report.view`, or when that row
 * is more than an hour old. A board polling the same view for freshness adds
 * at most one row an hour, not one per poll; a change of day, line or queue
 * is logged at once.
 */
export async function GET(req: Request) {
  const user = await requireRole(req, "lead");
  if (user instanceof Response) return user;
  const q = await reportQuery(req, user, scopeIds);
  if (q instanceof Response) return q;
  // Stage 10 P2: the outbound section beside the rest, narrowed by its own campaign and agent filters; over more than a
  // week, `outbound: null` and the section is its own read (`section=outbound`, which answers `{ outbound }` alone).
  const report = q.section === "outbound" ? { outbound: await readOutbound(q) }
    : q.window.days.length > OUTBOUND_INLINE_DAYS ? { ...await readReport(q), outbound: null }
    : await Promise.all([readReport(q), readOutbound(q)]).then(([base, outbound]) => ({ ...base, outbound }));
  const subject = viewSubject(q);
  const [last] = await db.select({ subject: accessLog.subject, at: accessLog.at }).from(accessLog)
    .where(and(eq(accessLog.userId, user.id), eq(accessLog.action, "report.view"))).orderBy(desc(accessLog.id)).limit(1);
  if (!last || last.subject !== subject || Date.now() - last.at.getTime() > REPORT_VIEW_RELOG_MS)
    await logAccess(db, { userId: user.id, action: "report.view", subject, req, detail: { range: q.window.range, line: q.numberId ?? null, queue: q.queueId ?? null,
      campaign: q.campaignId ?? null, agent: q.userId ?? null } });
  return json(report);
}

/** The view, as the access log's subject: `report:<from>..<to>` and the line and queue when narrowed. */
const viewSubject = (q: ReportQuery) =>
  `report:${q.window.from}..${q.window.to}${q.numberId !== undefined ? ` line=${q.numberId}` : ""}${q.queueId !== undefined ? ` queue=${q.queueId}` : ""}${
    q.campaignId !== undefined ? ` campaign=${q.campaignId}` : ""}${q.userId !== undefined ? ` agent=${q.userId}` : ""}`;
