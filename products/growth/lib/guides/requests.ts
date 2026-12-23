import { and, asc, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { DbOrTx } from "@/lib/db/client";
import { contacts, formSignups, guideFiles, guideRequests, guides, type GuideFileType, type GuideNotMailable, type GuideRequestState, type GuideVia, type SignupState } from "@/lib/db/schema";

/** A request names its contact, never an address of its own. */

export interface GuideRequestRow {
  id: string;
  contactId: string;
  /** For the page; the tool answers the contact's id only. */
  email: string;
  name: string | null;
  via: GuideVia;
  state: GuideRequestState;
  notMailable: GuideNotMailable | null;
  mailProblem: string | null;
  downloads: number;
  firstDownloadAt: Date | null;
  createdAt: Date;
  /** Null when the box was not ticked. */
  signup: SignupState | null;
}

export async function listGuideRequests(
  dbx: DbOrTx,
  guideId: string,
  opts: { cursor?: string | null; before?: string | null; limit?: number } = {},
): Promise<{ rows: GuideRequestRow[]; next: string | null; prev: string | null; total: number }> {
  const limit = clampLimit(opts.limit, { fallback: 50, max: 200 });
  const where: SQL[] = [eq(guideRequests.guideId, guideId)];
  const [total] = await dbx.select({ n: sql<number>`count(*)::int` }).from(guideRequests).where(and(...where));
  const back = positionOf(opts.before);
  const at = back ? null : positionOf(opts.cursor);
  if (at) where.push(or(lt(guideRequests.createdAt, at.at), and(eq(guideRequests.createdAt, at.at), lt(guideRequests.id, at.id)))!);
  if (back) where.push(or(gt(guideRequests.createdAt, back.at), and(eq(guideRequests.createdAt, back.at), gt(guideRequests.id, back.id)))!);
  const rows = await dbx
    .select({
      r: {
        id: guideRequests.id,
        contactId: guideRequests.contactId,
        via: guideRequests.via,
        state: guideRequests.state,
        notMailable: guideRequests.notMailable,
        mailProblem: guideRequests.mailProblem,
        downloads: sql<number>`${guideRequests.downloads} + ${guideRequests.pageDownloads}`.mapWith(Number),
        firstDownloadAt: guideRequests.firstDownloadAt,
        createdAt: guideRequests.createdAt,
      },
      email: contacts.email,
      name: sql<string | null>`nullif(btrim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), '')`,
      signup: formSignups.state,
    })
    .from(guideRequests)
    .innerJoin(contacts, eq(contacts.id, guideRequests.contactId))
    .leftJoin(formSignups, eq(formSignups.id, guideRequests.signupId))
    .where(and(...where))
    .orderBy(...(back ? [asc(guideRequests.createdAt), asc(guideRequests.id)] : [desc(guideRequests.createdAt), desc(guideRequests.id)]))
    .limit(limit + 1);
  const more = rows.length > limit;
  const read = rows.slice(0, limit);
  const page = (back ? read.reverse() : read).map((r) => ({ ...r.r, email: r.email, name: r.name, signup: r.signup ?? null }));
  const cursorOf = (r: GuideRequestRow | undefined) => (r ? encodeCursor({ k: r.createdAt, id: r.id }) : null);
  return {
    rows: page,
    total: total?.n ?? 0,
    next: back ? cursorOf(page.at(-1)) : more ? cursorOf(page.at(-1)) : null,
    prev: back ? (more ? cursorOf(page[0]) : null) : at ? cursorOf(page[0]) : null,
  };
}

function positionOf(raw: string | null | undefined): { at: Date; id: string } | null {
  const p = raw ? decodeCursor(raw) : null;
  if (!p || p === "invalid" || !p.k) return null;
  const at = new Date(p.k);
  return Number.isNaN(at.getTime()) ? null : { at, id: p.id };
}

export async function requestsForContact(
  dbx: DbOrTx,
  contactId: string,
): Promise<Array<{ id: string; guideId: string; guideName: string; guideTitle: string; cover: string; fileType: GuideFileType | null; createdAt: Date; downloads: number; state: GuideRequestState }>> {
  return dbx
    .select({
      id: guideRequests.id,
      guideId: guideRequests.guideId,
      guideName: guides.name,
      guideTitle: guides.title,
      cover: guides.cover,
      fileType: guideFiles.type,
      createdAt: guideRequests.createdAt,
      downloads: sql<number>`${guideRequests.downloads} + ${guideRequests.pageDownloads}`.mapWith(Number),
      state: guideRequests.state,
    })
    .from(guideRequests)
    .innerJoin(guides, eq(guides.id, guideRequests.guideId))
    .leftJoin(guideFiles, eq(guideFiles.id, guides.fileId))
    .where(eq(guideRequests.contactId, contactId))
    .orderBy(desc(guideRequests.createdAt), desc(guideRequests.id))
    .limit(50);
}

export const RESULT_DAYS = [7, 30, 90] as const;

export interface GuideFigures {
  days: number;
  requests: number;
  delivered: number;
  /** At least once, and the downloads in all. */
  downloaded: number;
  downloads: number;
  joined: number;
}

const EMPTY = (days: number): GuideFigures => ({ days, requests: 0, delivered: 0, downloaded: 0, downloads: 0, joined: 0 });

export async function guideFigures(dbx: DbOrTx, guideIds: readonly string[], days: number, now: Date = new Date()): Promise<Map<string, GuideFigures>> {
  const out = new Map<string, GuideFigures>(guideIds.map((id) => [id, EMPTY(days)]));
  if (guideIds.length === 0) return out;
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = (await dbx.execute(sql`
    SELECT r.guide_id, count(*)::int AS requests,
      count(*) FILTER (WHERE r.state = 'mailed')::int AS delivered,
      count(*) FILTER (WHERE r.downloads + r.page_downloads > 0)::int AS downloaded,
      coalesce(sum(r.downloads + r.page_downloads), 0)::int AS downloads,
      count(*) FILTER (WHERE s.state = 'confirmed')::int AS joined
    FROM guide_requests r LEFT JOIN form_signups s ON s.id = r.signup_id
    WHERE r.guide_id IN ${[...guideIds]} AND r.created_at >= ${since}::timestamptz
    GROUP BY r.guide_id`)) as unknown as Array<Omit<GuideFigures, "days"> & { guide_id: string }>;
  for (const r of rows) out.set(r.guide_id, { days, requests: r.requests, delivered: r.delivered, downloaded: r.downloaded, downloads: r.downloads, joined: r.joined });
  return out;
}

export async function guideResults(dbx: DbOrTx, guideId: string, days: number, now: Date = new Date()): Promise<GuideFigures> {
  return (await guideFigures(dbx, [guideId], days, now)).get(guideId) ?? EMPTY(days);
}

export async function requestCounts(dbx: DbOrTx, guideIds: readonly string[]): Promise<Map<string, number>> {
  if (guideIds.length === 0) return new Map();
  const rows = await dbx.select({ id: guideRequests.guideId, n: sql<number>`count(*)::int` }).from(guideRequests).where(inArray(guideRequests.guideId, [...guideIds])).groupBy(guideRequests.guideId);
  return new Map(rows.map((r) => [r.id, r.n]));
}
