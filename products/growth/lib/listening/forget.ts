import { desc, eq, inArray, sql } from "drizzle-orm";
import { forgetInQueue } from "./sources/bought";
import { stripCopies } from "./copies";
import type { Refused } from "@/lib/access/manage";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { listeningForgotten, mentions, users } from "@/lib/db/schema";
import { INBOX_REFUSE } from "./inbox-words";
import { sourceLabelOf } from "./inbox";
import { SETTINGS_REFUSE } from "./words";
import { retryOnDeadlock } from "@/lib/db/deadlock";

/**
 * Anyone may forget an author, because a person's request to be forgotten must not wait for a manager. Intake takes
 * `lockAuthor` for each candidate and reads this list under it before it stores; forgetting takes the same lock
 * first, then deletes and lists. So a read running while someone is forgotten either finished before (its rows are
 * deleted) or waits and finds them forgotten.
 */

/** Holds this transaction's lock on one author key until it ends. */
export async function lockAuthor(tx: DbOrTx, authorKey: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`listening.author:${authorKey}`}))`);
}

/** Read under `lockAuthor`. */
export async function isForgotten(tx: DbOrTx, authorKey: string): Promise<boolean> {
  const [row] = await tx.select({ key: listeningForgotten.authorKey }).from(listeningForgotten).where(eq(listeningForgotten.authorKey, authorKey)).limit(1);
  return !!row;
}

export interface ForgottenView {
  authorKey: string;
  shownAs: string;
  forgottenBy: string | null;
  forgottenAt: Date;
}

export async function listForgottenAuthors(dbx: DbOrTx, by: User): Promise<Refused | ForgottenView[]> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  const rows = await dbx
    .select({ authorKey: listeningForgotten.authorKey, shownAs: listeningForgotten.shownAs, forgottenBy: users.name, forgottenAt: listeningForgotten.forgottenAt })
    .from(listeningForgotten)
    .leftJoin(users, eq(users.id, listeningForgotten.forgottenBy))
    .orderBy(desc(listeningForgotten.forgottenAt));
  return rows.map((r) => ({ ...r, forgottenBy: r.forgottenBy ?? null }));
}

/** What was deleted stays deleted. */
export async function removeForgottenAuthor(db: Db, by: User, authorKey: string): Promise<Refused | { removed: true }> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  return db.transaction(async (tx) => {
    const gone = await tx.delete(listeningForgotten).where(eq(listeningForgotten.authorKey, authorKey)).returning({ key: listeningForgotten.authorKey });
    if (!gone.length) return { error: SETTINGS_REFUSE.forgottenNotFound };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "inbox.forgotten_removed", targetType: "author", meta: { source: authorKey.split(":")[0] ?? null } });
    return { removed: true as const };
  });
}

/** By source and handle only. */
export function shownAs(m: { authorHandle: string | null; authorName: string | null; source: string; network: string | null }): string {
  const handle = m.authorHandle ? (m.authorHandle.startsWith("@") ? m.authorHandle : `@${m.authorHandle}`) : (m.authorName ?? "Someone");
  return `${handle} on ${sourceLabelOf(m.source, m.network)}`;
}

/**
 * In one transaction. Open to agents too. Leads or notes already in Fennec stay there. The activity entry names only
 * the source.
 */
export async function forgetAuthor(db: Db, by: User, mentionId: string): Promise<Refused | { forgotten: string; deleted: number }> {
  return retryOnDeadlock(() => db.transaction((tx) => forgetAuthorIn(tx, { type: "user", id: by.id }, mentionId)));
}

/**
 * In the caller's transaction (a person's erase on Compliance); `actor` is a person, or the system for an erase's
 * part.
 */
export async function forgetAuthorIn(tx: Tx, actor: Actor, mentionId: string): Promise<Refused | { forgotten: string; deleted: number }> {
  const [row] = await tx
    .select({ authorKey: mentions.authorKey, authorHandle: mentions.authorHandle, authorName: mentions.authorName, source: mentions.source, network: mentions.network })
    .from(mentions)
    .where(eq(mentions.id, mentionId))
    .limit(1);
  if (!row) return { error: INBOX_REFUSE.notFound };
  if (!row.authorKey) return { error: row.network === "facebook" || row.network === "instagram" ? INBOX_REFUSE.noMetaAuthor : INBOX_REFUSE.noAuthor };
  // As intake takes it: a read running now either finished (its rows go below) or waits and finds them forgotten.
  await lockAuthor(tx, row.authorKey);
  const shown = shownAs(row);
  await tx.insert(listeningForgotten).values({ authorKey: row.authorKey, shownAs: shown, forgottenBy: actor.type === "user" ? actor.id : null }).onConflictDoNothing();
  // Their rows locked before the copies are stripped: a copy made meanwhile waits for this and finds them gone.
  const theirRows = await tx.select({ id: mentions.id, title: mentions.title, words: mentions.words, authorName: mentions.authorName, authorHandle: mentions.authorHandle }).from(mentions).where(eq(mentions.authorKey, row.authorKey)).for("update");
  await stripCopies(tx, theirRows);
  // A provider's batch still in the queue loses their mentions too.
  await forgetInQueue(tx, row.source, row.authorKey);
  const gone = await tx.delete(mentions).where(eq(mentions.authorKey, row.authorKey)).returning({ id: mentions.id, remoteId: mentions.remoteId });
  // What they wrote also sits in other people's items, as the comment those answer.
  const theirs = gone.map((g) => g.remoteId);
  if (theirs.length) await tx.update(mentions).set({ parent: sql`${mentions.parent} - 'words' - 'author_name'` }).where(inArray(sql`${mentions.parent}->>'remote_id'`, theirs));
  await writeAudit(tx, { actor, action: "inbox.author_forgotten", targetType: "author", meta: { source: row.authorKey.split(":")[0] ?? null, deleted: gone.length } });
  return { forgotten: shown, deleted: gone.length };
}

/** Null for an outlet (nothing to forget). */
export const forgetAs = (i: { author: { key: string | null; handle: string | null; name: string | null }; source: string; network: string | null }): string | null =>
  i.author.key ? shownAs({ authorHandle: i.author.handle, authorName: i.author.name, source: i.source, network: i.network }) : null;
