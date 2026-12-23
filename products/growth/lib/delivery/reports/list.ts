import { and, desc, eq, gt, lt, or, sql, type SQL } from "drizzle-orm";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { DbOrTx } from "@/lib/db/client";
import { bounceReports, campaigns, mailServices, type BounceAction, type BounceMatched, type BounceReportKind, type BounceReportSource } from "@/lib/db/schema";

export interface BounceRow {
  id: string;
  receivedAt: Date;
  reportedAt: Date;
  source: BounceReportSource;
  serviceId: string | null;
  serviceName: string | null;
  kind: BounceReportKind;
  address: string | null;
  code: string | null;
  detail: string | null;
  matched: BounceMatched;
  campaignId: string | null;
  campaignName: string | null;
  action: BounceAction;
  /** For "Counted: 2 of 3". */
  softInRow: number | null;
}

export const BOUNCE_SOURCES: readonly BounceReportSource[] = ["resend", "ses", "postmark", "sendgrid", "mailbox"];
export const BOUNCE_KINDS: readonly BounceReportKind[] = ["hard", "soft", "complaint", "unsubscribed", "other"];
export const BOUNCE_MATCHED: readonly BounceMatched[] = ["campaign", "test", "confirmation", "address_only", "none"];

export interface BounceFilter {
  source?: BounceReportSource;
  kind?: BounceReportKind;
  matched?: BounceMatched;
  cursor?: string | null;
  before?: string | null;
  limit?: number;
}

export async function listBounceReports(dbx: DbOrTx, f: BounceFilter = {}): Promise<{ rows: BounceRow[]; next: string | null; prev: string | null; total: number }> {
  const limit = Math.max(1, Math.min(100, f.limit ?? 50));
  const where: SQL[] = [];
  if (f.source) where.push(eq(bounceReports.source, f.source));
  if (f.kind) where.push(eq(bounceReports.kind, f.kind));
  if (f.matched) where.push(eq(bounceReports.matched, f.matched));
  const [total] = await dbx.select({ n: sql<number>`count(*)::int` }).from(bounceReports).where(where.length ? and(...where) : undefined);
  const back = f.before ? decodeCursor(f.before) : null;
  const at = !back && f.cursor ? decodeCursor(f.cursor) : null;
  const pos = (c: typeof at) => (c && c !== "invalid" && c.k ? { k: new Date(c.k), id: c.id } : null);
  const after = pos(at);
  const before = pos(back);
  if (after) where.push(or(lt(bounceReports.receivedAt, after.k), and(eq(bounceReports.receivedAt, after.k), lt(bounceReports.id, after.id)))!);
  if (before) where.push(or(gt(bounceReports.receivedAt, before.k), and(eq(bounceReports.receivedAt, before.k), gt(bounceReports.id, before.id)))!);
  const rows = await dbx
    .select({
      r: bounceReports,
      serviceName: mailServices.name,
      campaignName: campaigns.name,
      softInRow: sql<number | null>`(SELECT h.soft_in_row FROM address_health h WHERE h.normalized_email = ${bounceReports.address})`,
    })
    .from(bounceReports)
    .leftJoin(mailServices, eq(mailServices.id, bounceReports.serviceId))
    .leftJoin(campaigns, eq(campaigns.id, bounceReports.campaignId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(...(before ? [bounceReports.receivedAt, bounceReports.id] : [desc(bounceReports.receivedAt), desc(bounceReports.id)]))
    .limit(limit + 1);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  if (before) page.reverse();
  const out = page.map(({ r, serviceName, campaignName, softInRow }) => ({ ...r, serviceName: serviceName ?? null, campaignName: campaignName ?? null, softInRow }));
  const last = out.at(-1);
  const first = out[0];
  return {
    rows: out,
    next: (before || more) && last ? encodeCursor({ k: last.receivedAt, id: last.id }) : null,
    prev: (after || (before && more)) && first ? encodeCursor({ k: first.receivedAt, id: first.id }) : null,
    total: total?.n ?? 0,
  };
}
