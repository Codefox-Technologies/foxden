import { and, desc, eq, gt, inArray, isNotNull, isNull, type SQL } from "drizzle-orm";
import { termsBound } from "./keeping";
import { alias } from "drizzle-orm/pg-core";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { listeningSources, mentions, users } from "@/lib/db/schema";
import { IDEA_NOTE_MAX, IDEA_REFUSE } from "./idea-words";
import { sourceLabelOf, whoOf } from "./inbox";
import { INBOX_REFUSE, webHref } from "./inbox-words";
import { mentionMaterialId } from "./material";
import { mayGoToAi } from "./to-ai";

/**
 * What the person wrote and their name stay in the item, for the company's keeping period only; a draft reads the
 * item afresh.
 */

export interface IdeaView {
  itemId: string;
  materialId: string;
  source: string;
  network: string | null;
  sourceLabel: string;
  /** Not an outlet. */
  person: boolean;
  /** Null once the name is past its keeping. */
  author: string | null;
  heading: string | null;
  words: string | null;
  url: string | null;
  heardAt: Date;
  savedBy: string | null;
  savedAt: Date;
  note: string | null;
  usedAt: Date | null;
}

const ideaBy = alias(users, "idea_by_user");

/** An item whose words are past the company's keeping period has nothing to draft from and is refused. */
/** A person's judgement that the author may be quoted, so never an agent's. */
export async function markQuote(db: Db, by: User, itemId: string, on: boolean, now: Date = new Date()): Promise<Refused | { quote: boolean; changed: boolean }> {
  if (by.kind === "agent") return { error: IDEA_REFUSE.quotePerson };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(mentions).where(eq(mentions.id, itemId)).for("update").limit(1);
    if (!row) return { error: INBOX_REFUSE.notFound };
    if (!on) {
      if (!row.quoteAt) return { quote: false, changed: false };
      await tx.update(mentions).set({ quoteBy: null, quoteAt: null }).where(eq(mentions.id, itemId));
    } else {
      if (row.quoteAt) return { quote: true, changed: false };
      if (row.kind === "message" || !(await mayGoToAi(tx, row.source))) return { error: IDEA_REFUSE.notToAi };
      const [src] = await tx.select({ keepHours: listeningSources.keepHours }).from(listeningSources).where(eq(listeningSources.id, row.source)).limit(1);
      if (termsBound(row, src?.keepHours ?? null)) return { error: IDEA_REFUSE.quoteTerms };
      if (row.wordsUntil <= now || !row.words?.trim()) return { error: IDEA_REFUSE.gone };
      if (!webHref(row.url)) return { error: IDEA_REFUSE.quoteNoLink };
      await tx.update(mentions).set({ quoteBy: by.id, quoteAt: now }).where(eq(mentions.id, itemId));
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "inbox.quote_marked", targetType: "mention", targetId: itemId, meta: { on } });
    return { quote: on, changed: true };
  });
}

export async function saveIdea(db: Db, by: User, itemId: string, input: { note?: unknown; clear?: unknown }, now: Date = new Date()): Promise<Refused | { idea: IdeaView | null; changed: boolean }> {
  if (input.note !== undefined && input.note !== null && typeof input.note !== "string") return { error: IDEA_REFUSE.noteShape };
  const note = typeof input.note === "string" ? input.note.replace(/\s+/g, " ").trim() : "";
  if (note.length > IDEA_NOTE_MAX) return { error: IDEA_REFUSE.noteLong };
  const clear = input.clear === true;
  const done = await db.transaction(async (tx): Promise<Refused | { changed: boolean }> => {
    const [row] = await tx.select().from(mentions).where(eq(mentions.id, itemId)).for("update").limit(1);
    if (!row) return { error: INBOX_REFUSE.notFound };
    if (clear) {
      if (!row.ideaAt) return { changed: false };
      await tx.update(mentions).set({ ideaBy: null, ideaAt: null, ideaNote: null, ideaUsedAt: null }).where(eq(mentions.id, itemId));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "inbox.idea_saved", targetType: "mention", targetId: itemId, meta: { cleared: true } });
      return { changed: true };
    }
    if (row.wordsUntil <= now) return { error: IDEA_REFUSE.gone };
    if (row.kind === "message" || !(await mayGoToAi(tx, row.source))) return { error: IDEA_REFUSE.notToAi };
    const same = !!row.ideaAt && (row.ideaNote ?? "") === note && row.ideaBy === by.id;
    if (same) return { changed: false };
    await tx
      .update(mentions)
      .set({ ideaBy: by.id, ideaAt: row.ideaAt ?? now, ideaNote: note || null })
      .where(eq(mentions.id, itemId));
    // Ids and whether a line was kept: never the line, nor what the person wrote.
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "inbox.idea_saved", targetType: "mention", targetId: itemId, meta: { cleared: false, again: !!row.ideaAt, line: note.length > 0 } });
    return { changed: true };
  });
  if ("error" in done) return done;
  const [idea] = clear ? [] : await ideasWhere(db, eq(mentions.id, itemId), now, 1);
  return { idea: idea ?? null, changed: done.changed };
}

/** An idea whose words are past the company's keeping period is no longer listed. */
export async function listIdeas(dbx: DbOrTx, _viewer: Pick<User, "id">, opts: { used?: boolean; limit?: number } = {}, now: Date = new Date()): Promise<IdeaView[]> {
  const used = opts.used === undefined ? undefined : opts.used ? isNotNull(mentions.ideaUsedAt) : isNull(mentions.ideaUsedAt);
  return ideasWhere(dbx, and(isNotNull(mentions.ideaAt), used), now, Math.min(Math.max(1, opts.limit ?? 50), 100));
}

async function ideasWhere(dbx: DbOrTx, where: SQL | undefined, now: Date, limit: number): Promise<IdeaView[]> {
  const rows = await dbx
    .select({ m: mentions, savedBy: ideaBy.name, sourceLabel: listeningSources.label })
    .from(mentions)
    .leftJoin(ideaBy, eq(ideaBy.id, mentions.ideaBy))
    .leftJoin(listeningSources, eq(listeningSources.id, mentions.source))
    .where(and(where, isNotNull(mentions.ideaAt), gt(mentions.wordsUntil, now)))
    .orderBy(desc(mentions.ideaAt), desc(mentions.id))
    .limit(limit);
  return rows.map(({ m, savedBy, sourceLabel }) => {
    const nameGone = !!m.nameUntil && m.nameUntil <= now;
    return {
      itemId: m.id,
      materialId: mentionMaterialId(m.id),
      source: m.source,
      network: m.network,
      sourceLabel: sourceLabelOf(m.source, m.network, sourceLabel),
      person: !!m.authorKey,
      author: m.authorName || m.authorHandle ? (nameGone ? null : whoOf({ authorName: m.authorName, authorHandle: m.authorHandle, network: m.network, source: m.source })) : m.outlet,
      heading: m.title,
      words: m.words,
      url: m.url,
      heardAt: m.heardAt,
      savedBy: savedBy ?? null,
      savedAt: m.ideaAt!,
      note: m.ideaNote,
      usedAt: m.ideaUsedAt,
    };
  });
}

/** One picked without being an idea is left as it is. */
export async function markIdeaUsed(dbx: DbOrTx, mentionIds: readonly string[], at: Date = new Date()): Promise<number> {
  if (!mentionIds.length) return 0;
  const done = await dbx
    .update(mentions)
    .set({ ideaUsedAt: at })
    .where(and(inArray(mentions.id, [...mentionIds]), isNotNull(mentions.ideaAt), isNull(mentions.ideaUsedAt)))
    .returning({ id: mentions.id });
  return done.length;
}
