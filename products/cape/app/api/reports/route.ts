import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { accessLog } from "@/lib/db/schema/admin";
import { users } from "@/lib/db/schema/auth";
import { consoleUser } from "@/lib/agent/api";
import { canLead } from "@/lib/auth/roles";
import { logAccess } from "@/lib/admin/access-log";
import { json } from "@/lib/admin/http";
import { readPerson, readReport, scopeIds, type ReportQuery } from "@/lib/reports/read";
import { reportQuery } from "@/lib/reports/request";
import { OUTBOUND_INLINE_DAYS, readOutbound } from "@/lib/reports/outbound-read";

export const dynamic = "force-dynamic";

export const REPORT_VIEW_RELOG_MS = 60 * 60_000;

/** Logged once per view, not once per read, so a polling board does not fill the log. */
export async function GET(req: Request) {
  const user = await consoleUser(req, false);
  if (user instanceof Response) return user;
  const q = await reportQuery(req, user, scopeIds);
  if (q instanceof Response) return q;
  const people = canLead(user) ? await db.select({ userId: users.id, name: users.name }).from(users)
    .where(and(eq(users.kind, "person"), isNull(users.deactivatedAt))).orderBy(asc(users.name)) : [];
  const report = q.personId !== undefined ? { ...await readPerson(q, q.personId), people }
    : q.section === "outbound" ? { outbound: await readOutbound(q) }
    : q.window.days.length > OUTBOUND_INLINE_DAYS ? { kind: "team" as const, ...await readReport(q), outbound: null, people }
    : await Promise.all([readReport(q), readOutbound(q)]).then(([base, outbound]) => ({ kind: "team" as const, ...base, outbound, people }));
  const subject = viewSubject(q);
  const [last] = await db.select({ subject: accessLog.subject, at: accessLog.at }).from(accessLog)
    .where(and(eq(accessLog.userId, user.id), eq(accessLog.action, "report.view"))).orderBy(desc(accessLog.id)).limit(1);
  if (!last || last.subject !== subject || Date.now() - last.at.getTime() > REPORT_VIEW_RELOG_MS)
    await logAccess(db, { userId: user.id, action: "report.view", subject, req, detail: { range: q.window.range, line: q.numberId ?? null, queue: q.queueId ?? null,
      campaign: q.campaignId ?? null, agent: q.userId ?? null, person: q.personId ?? null } });
  return json(report);
}

const viewSubject = (q: ReportQuery & { personId?: string }) =>
  `report:${q.window.from}..${q.window.to}${q.numberId !== undefined ? ` line=${q.numberId}` : ""}${q.queueId !== undefined ? ` queue=${q.queueId}` : ""}${
    q.campaignId !== undefined ? ` campaign=${q.campaignId}` : ""}${q.userId !== undefined ? ` agent=${q.userId}` : ""}${
    q.personId !== undefined ? ` person=${q.personId}` : ""}`;
