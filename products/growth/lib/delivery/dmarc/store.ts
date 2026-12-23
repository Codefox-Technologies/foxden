import { and, desc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { dmarcReports, dmarcRows, sendingDomains } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { DmarcAggregate } from "./parse";

/**
 * Only a report about a domain this workspace sends from is kept, once by who sent it and its id, so one sent or read
 * twice counts once.
 */

export type DmarcStored = "stored" | "seen" | "not_ours";

const WEEK_MS = 7 * 86_400_000;
const ROWS_AT_ONCE = 1000;

export async function storeDmarcReport(db: Db, report: DmarcAggregate, opts: { mailboxId: string | null; now: Date }): Promise<DmarcStored> {
  const [domain] = await db
    .select({ id: sendingDomains.id })
    .from(sendingDomains)
    .where(and(isNull(sendingDomains.removedAt), sql`lower(${sendingDomains.domain}) = ${report.domain}`))
    .limit(1);
  if (!domain) return "not_ours";

  const messages = report.rows.reduce((sum, r) => sum + r.messages, 0);
  const passed = report.rows.reduce((sum, r) => sum + (r.passed ? r.messages : 0), 0);
  return db.transaction(async (tx) => {
    const [kept] = await tx
      .insert(dmarcReports)
      .values({
        id: newId("dmr"),
        mailboxId: opts.mailboxId,
        orgName: report.orgName,
        orgEmail: report.orgEmail,
        reportId: report.reportId,
        domain: report.domain,
        domainId: domain.id,
        policy: report.policy,
        beginsAt: report.begins,
        endsAt: report.ends,
        messages,
        passed,
        failed: messages - passed,
        receivedAt: opts.now,
      })
      .onConflictDoNothing()
      .returning({ id: dmarcReports.id });
    if (!kept) return "seen";
    for (let at = 0; at < report.rows.length; at += ROWS_AT_ONCE) {
      await tx.insert(dmarcRows).values(report.rows.slice(at, at + ROWS_AT_ONCE).map((r, i) => ({ reportId: kept.id, n: at + i, ...r })));
    }
    return "stored";
  });
}

export interface DmarcWeek {
  reports: number;
  messages: number;
  passed: number;
  failed: number;
  unknownSources: number;
  from: Date;
  to: Date;
}

const inWeek = (domainId: string, now: Date) => and(eq(dmarcReports.domainId, domainId), gt(dmarcReports.endsAt, new Date(now.getTime() - WEEK_MS)), lte(dmarcReports.endsAt, now));

export async function dmarcWeek(dbx: DbOrTx, domainId: string, now: Date): Promise<DmarcWeek> {
  const [sums] = await dbx
    .select({
      reports: sql<number>`count(*)::int`,
      messages: sql<number>`coalesce(sum(${dmarcReports.messages}), 0)::int`,
      passed: sql<number>`coalesce(sum(${dmarcReports.passed}), 0)::int`,
      failed: sql<number>`coalesce(sum(${dmarcReports.failed}), 0)::int`,
    })
    .from(dmarcReports)
    .where(inWeek(domainId, now));
  const [unknown] = await dbx
    .select({ n: sql<number>`count(DISTINCT ${dmarcRows.sourceIp})::int` })
    .from(dmarcRows)
    .innerJoin(dmarcReports, eq(dmarcReports.id, dmarcRows.reportId))
    .where(and(inWeek(domainId, now), eq(dmarcRows.passed, false)));
  return { reports: sums?.reports ?? 0, messages: sums?.messages ?? 0, passed: sums?.passed ?? 0, failed: sums?.failed ?? 0, unknownSources: unknown?.n ?? 0, from: new Date(now.getTime() - WEEK_MS), to: now };
}

export async function dmarcSourcesWeek(dbx: DbOrTx, domainId: string, now: Date, limit: number): Promise<Array<{ sourceIp: string; messages: number }>> {
  const messages = sql<number>`sum(${dmarcRows.messages})::int`;
  return dbx
    .select({ sourceIp: dmarcRows.sourceIp, messages })
    .from(dmarcRows)
    .innerJoin(dmarcReports, eq(dmarcReports.id, dmarcRows.reportId))
    .where(and(inWeek(domainId, now), eq(dmarcRows.passed, false)))
    .groupBy(dmarcRows.sourceIp)
    .orderBy(desc(messages), dmarcRows.sourceIp)
    .limit(limit);
}
