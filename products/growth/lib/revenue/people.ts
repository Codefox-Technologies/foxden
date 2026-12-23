import { and, desc, eq, isNull, lt, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { contacts, siteVisitors, touches, trackedSites, visitObjections } from "@/lib/db/schema";
import { classify, loadChannels } from "./channels";
import { PEOPLE_REFUSE } from "./words";

/**
 * "Stop connecting my visits to me" deletes their joined browsers, those browsers' visits and every touch of theirs,
 * and refuses any later join. Never held; only the person connects their visits again.
 */

export interface PersonTouch {
  id: number;
  at: Date;
  kind: string;
  source: string;
  medium: string;
  campaign: string;
  content: string;
  referrerHost: string;
  clickKind: string;
  objectKind: string | null;
  objectId: string | null;
  objectName: string | null;
  detail: Record<string, unknown>;
  channel: string;
}

export const objectNameSql = (kind: SQL, id: SQL): SQL => sql`CASE ${kind}
  WHEN 'campaign' THEN (SELECT name FROM campaigns WHERE id = ${id})
  WHEN 'journey' THEN (SELECT name FROM journeys WHERE id = ${id})
  WHEN 'page' THEN (SELECT name FROM pages WHERE id = ${id})
  WHEN 'form' THEN (SELECT name FROM forms WHERE id = ${id})
  WHEN 'post' THEN (SELECT name FROM posts WHERE id = ${id})
  WHEN 'short_link' THEN (SELECT name FROM short_links WHERE id = ${id})
  WHEN 'referral_program' THEN (SELECT name FROM referral_programs WHERE id = ${id})
  WHEN 'blog_post' THEN (SELECT headline FROM blog_posts WHERE id = ${id})
  END`;
const OBJECT_NAME = sql<string | null>`${objectNameSql(sql`${touches.objectKind}`, sql`${touches.objectId}`)}`;

export async function contactTouches(dbx: DbOrTx, contactId: string, opts: { limit?: number; before?: number | null } = {}): Promise<{ touches: PersonTouch[]; more: boolean }> {
  const limit = Math.min(Math.max(1, opts.limit ?? 50), 200);
  const rows = await dbx
    .select({
      id: touches.id,
      at: touches.at,
      kind: touches.kind,
      source: touches.source,
      medium: touches.medium,
      campaign: touches.campaign,
      content: touches.content,
      referrerHost: touches.referrerHost,
      clickKind: touches.clickKind,
      objectKind: touches.objectKind,
      objectId: touches.objectId,
      objectName: OBJECT_NAME,
      detail: touches.detail,
    })
    .from(touches)
    .where(and(eq(touches.contactId, contactId), opts.before ? lt(touches.id, opts.before) : undefined))
    .orderBy(desc(touches.at), desc(touches.id))
    .limit(limit + 1);
  const set = await loadChannels(dbx);
  const page = rows.slice(0, limit).map((r) => ({
    ...r,
    channel: classify(set, { source: r.source, medium: r.medium, campaign: r.campaign, referrer: r.referrerHost, click: r.clickKind, kind: r.kind === "email_click" ? "email_click" : r.kind === "referral" ? "referral" : null }).name,
  }));
  return { touches: page, more: rows.length > limit };
}

export async function visitsStopped(dbx: DbOrTx, contactId: string): Promise<{ at: Date; how: "person" | "manager" } | null> {
  const [row] = await dbx.select({ at: visitObjections.at, how: visitObjections.how }).from(visitObjections).where(eq(visitObjections.contactId, contactId)).limit(1);
  return row ?? null;
}

export async function aSiteRemembers(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx.select({ id: trackedSites.id }).from(trackedSites).where(and(isNull(trackedSites.archivedAt), eq(trackedSites.mode, "remember"))).limit(1);
  return Boolean(row);
}

/** From their own preferences page (`how: "person"`), or by a manager on their request. Never held. */
export async function stopContactVisits(db: Db, by: User | null, contactId: string, how: "person" | "manager"): Promise<Refused | { stopped: true; changed: boolean }> {
  if (how === "manager" && (!by || !canManage(by))) return { error: PEOPLE_REFUSE.manage };
  return db.transaction(async (tx) => {
    // The contact's row is locked, so a join waiting on it (`joinVisitor` takes it to share) sees the objection.
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
    if (!contact) return { error: PEOPLE_REFUSE.notFound(contactId) };
    const made = await tx.insert(visitObjections).values({ contactId, how, by: how === "manager" ? by!.id : null }).onConflictDoNothing().returning({ id: visitObjections.contactId });
    await tx.delete(siteVisitors).where(eq(siteVisitors.contactId, contactId));
    await tx.delete(touches).where(eq(touches.contactId, contactId));
    if (how === "manager" && made.length) await writeAudit(tx, { actor: { type: "user", id: by!.id }, action: "contact.visits_stopped", targetType: "contact", targetId: contactId });
    return { stopped: true, changed: made.length > 0 };
  });
}

export async function connectContactVisits(db: Db, contactId: string): Promise<{ changed: boolean }> {
  const gone = await db.delete(visitObjections).where(eq(visitObjections.contactId, contactId)).returning({ id: visitObjections.contactId });
  return { changed: gone.length > 0 };
}
