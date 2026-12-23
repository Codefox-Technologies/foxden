import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import { fennecPeer } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { contactChanges, contacts, users, type ConsentBasis, type ContactChangeKind } from "@/lib/db/schema";
import { managedInFennecCount } from "@/lib/fennec/words";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { tell } from "@/lib/notifications/service";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { changeSubscriptions, leftAloneNote, liveTopic } from "./consent";
import { archiveContacts, checkTags, filterWhere, paramsOfFilter, resolveFilter, tagContacts, type ContactFilter } from "./contacts";
import { figure, LIMITS } from "./words";
import { HEAD } from "@/lib/brand/head";
import { markFromSegment } from "@/lib/feedback/marks";

/**
 * It runs through the same functions as a change to picked contacts, as the same person, so the rules and the
 * refusals are the same. More than a thousand go a job at a time by contact id, keeping how far it has got, so a job
 * that dies goes on from there.
 */

export const CHANGE_KINDS = ["tag", "untag", "subscribe", "unsubscribe", "archive", "restore"] as const;

export type ContactChange =
  | { kind: "tag" | "untag"; tags: string[] }
  | { kind: "subscribe"; topicId: string; basis: ConsentBasis; note: string | null }
  | { kind: "unsubscribe"; topicId: string }
  | { kind: "archive" | "restore" };

export const CHANGE_BATCH = LIMITS.bulk;

export const CHANGE_WORDS: Readonly<Record<ContactChangeKind, { doing: string; done: string }>> = {
  tag: { doing: "Tagging", done: "tagged" },
  untag: { doing: "Taking a tag off", done: "had a tag taken off" },
  subscribe: { doing: "Subscribing", done: "subscribed" },
  unsubscribe: { doing: "Unsubscribing", done: "unsubscribed" },
  archive: { doing: "Archiving", done: "archived" },
  restore: { doing: "Restoring", done: "restored" },
};

const contactsWord = (n: number) => `${figure(n)} ${n === 1 ? "contact" : "contacts"}`;

export async function readChange(dbx: DbOrTx, raw: { kind?: unknown; tags?: unknown; topicId?: unknown; basis?: unknown; note?: unknown }): Promise<ContactChange | Refused> {
  const kind = raw.kind;
  if (!(CHANGE_KINDS as readonly unknown[]).includes(kind)) return { error: `change must be one of ${CHANGE_KINDS.join(", ")}.` };
  if (kind === "tag" || kind === "untag") {
    const tags = checkTags(Array.isArray(raw.tags) ? raw.tags.filter((t): t is string => typeof t === "string") : []);
    if (!Array.isArray(tags)) return tags;
    if (tags.length === 0) return { error: "Name at least one tag." };
    return { kind, tags };
  }
  if (kind === "subscribe" || kind === "unsubscribe") {
    const topic = await liveTopic(dbx, typeof raw.topicId === "string" ? raw.topicId.trim() : "");
    if ("error" in topic) return topic;
    if (kind === "unsubscribe") return { kind, topicId: topic.id };
    const basis = raw.basis === undefined || raw.basis === null || raw.basis === "" ? "consent" : raw.basis;
    if (basis !== "consent" && basis !== "customer") return { error: 'basis must be "consent" (they asked) or "customer" (an existing customer).' };
    const note = typeof raw.note === "string" ? raw.note.trim() || null : null;
    if (note && note.length > LIMITS.note) return { error: `Keep the note under ${LIMITS.note} characters.` };
    return { kind, topicId: topic.id, basis, note };
  }
  return { kind: kind as "archive" | "restore" };
}

async function idsMatching(dbx: DbOrTx, where: ReturnType<typeof filterWhere>, after: string | null, limit: number): Promise<string[]> {
  const rows = (await dbx.execute(sql`
    SELECT c.id FROM contacts c
    WHERE ${where}${after ? sql` AND c.id > ${after}` : sql``}
    ORDER BY c.id
    LIMIT ${limit}`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

type Batch = { changed: number; inFennec: number; left: { theirOwn: number; confirming: number } };
const NONE_LEFT = { theirOwn: 0, confirming: 0 } as const;

/**
 * Archive and restore leave Fennec's contacts, and a subscribe leaves who unsubscribed themselves or waits to
 * confirm: each counted.
 */
async function applyBatch(db: Db, by: User, ids: string[], change: ContactChange, via: Via): Promise<Refused | Batch> {
  if (ids.length === 0) return { changed: 0, inFennec: 0, left: { ...NONE_LEFT } };
  if (change.kind === "tag" || change.kind === "untag") {
    const done = await tagContacts(db, by, ids, change.tags, { untag: change.kind === "untag", via });
    return "error" in done ? done : { changed: done.changed, inFennec: 0, left: { ...NONE_LEFT } };
  }
  if (change.kind === "subscribe" || change.kind === "unsubscribe") {
    const done = await changeSubscriptions(db, by, {
      contactIds: ids,
      topicId: change.topicId,
      to: change.kind === "subscribe" ? "subscribed" : "unsubscribed",
      ...(change.kind === "subscribe" ? { basis: change.basis, note: change.note } : {}),
      via,
    });
    return "error" in done ? done : { changed: done.changed, inFennec: 0, left: done.left };
  }
  const own = (await db.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, ids), eq(contacts.managedBy, "growth")))).map((r) => r.id);
  const inFennec = ids.length - own.length;
  if (own.length === 0) return { changed: 0, inFennec, left: { ...NONE_LEFT } };
  const done = await archiveContacts(db, by, own, { restore: change.kind === "restore", via });
  return "error" in done ? done : { changed: done.changed, inFennec, left: { ...NONE_LEFT } };
}

function leftNote(done: Batch, of: number): string | null {
  const parts = [done.inFennec ? managedInFennecCount(done.inFennec, of, fennecPeer()?.origin ?? null) : null, leftAloneNote(done.left)].filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

export type ChangeAnswer =
  | { state: "done"; matched: number; changed: number; inFennec: number; left: { theirOwn: number; confirming: number }; note: string | null; changeId: null }
  | { state: "running"; matched: number; changeId: string };

/** A filter that matches nobody changes nothing. */
export async function changeMatching(db: Db, by: User, input: { filter: ContactFilter; change: Record<string, unknown>; via: Via }): Promise<Refused | ChangeAnswer> {
  const change = await readChange(db, input.change);
  if ("error" in change) return change;
  const filter = await resolveFilter(db, input.filter);
  if ("error" in filter) return filter;
  // Remembered as made from answers, for the review gating check.
  await markFromSegment(db, by, input.filter.segment, change);
  const where = filterWhere(filter);
  const [counted] = (await db.execute(sql`SELECT count(*)::int AS n FROM contacts c WHERE ${where}`)) as unknown as Array<{ n: number }>;
  const matched = counted?.n ?? 0;
  if (matched <= CHANGE_BATCH) {
    const ids = await idsMatching(db, where, null, CHANGE_BATCH);
    const done = await applyBatch(db, by, ids, change, input.via);
    if ("error" in done) return done;
    return { state: "done", matched, changed: done.changed, inFennec: done.inFennec, left: done.left, note: leftNote(done, ids.length), changeId: null };
  }
  const id = newId("chg");
  await db.transaction(async (tx) => {
    await tx.insert(contactChanges).values({ id, kind: change.kind, filter: input.filter as Record<string, unknown>, change: change as Record<string, unknown>, matched, createdBy: by.id, byTool: madeByTool(by, input.via) });
    await enqueueJob(tx, "contacts.change", { changeId: id }, { idempotencyKey: `contacts.change:${id}:start` });
  });
  return { state: "running", matched, changeId: id };
}

export type ContactChangeRow = typeof contactChanges.$inferSelect;

export async function runContactChange(changeId: string, db: Db = getDb()): Promise<void> {
  const [row] = await db.select().from(contactChanges).where(eq(contactChanges.id, changeId)).limit(1);
  if (!row || row.state !== "running") return;
  const [by] = row.createdBy ? await db.select().from(users).where(eq(users.id, row.createdBy)).limit(1) : [];
  if (!by) return finish(db, row, "failed", `The person who started it is no longer in ${HEAD.name}, so it stopped where it was.`);
  const change = row.change as unknown as ContactChange;
  const filter = await resolveFilter(db, row.filter as ContactFilter);
  if ("error" in filter) return finish(db, row, "failed", filter.error);
  const ids = await idsMatching(db, filterWhere(filter), row.cursor, CHANGE_BATCH);
  // As whoever started it, from where they asked: a tool's change is a tool's to the last batch.
  const done = await applyBatch(db, by, ids, change, row.byTool ? "tool" : "screen");
  if ("error" in done) return finish(db, row, "failed", done.error);
  const cursor = ids.at(-1) ?? row.cursor;
  const last = ids.length < CHANGE_BATCH;
  await db.transaction(async (tx) => {
    await tx
      .update(contactChanges)
      .set({
        read: sql`${contactChanges.read} + ${ids.length}`,
        changed: sql`${contactChanges.changed} + ${done.changed}`,
        inFennec: sql`${contactChanges.inFennec} + ${done.inFennec}`,
        leftTheirOwn: sql`${contactChanges.leftTheirOwn} + ${done.left.theirOwn}`,
        leftConfirming: sql`${contactChanges.leftConfirming} + ${done.left.confirming}`,
        cursor,
      })
      .where(eq(contactChanges.id, row.id));
    if (!last) await enqueueJob(tx, "contacts.change", { changeId: row.id }, { idempotencyKey: `contacts.change:${row.id}:${cursor}` });
  });
  if (last) {
    const [now] = await db.select().from(contactChanges).where(eq(contactChanges.id, row.id)).limit(1);
    await finish(db, now!, "done", null);
  }
}

async function finish(db: Db, row: ContactChangeRow, state: "done" | "failed", error: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    const [ended] = await tx
      .update(contactChanges)
      .set({ state, error, finishedAt: new Date() })
      .where(and(eq(contactChanges.id, row.id), eq(contactChanges.state, "running")))
      .returning();
    if (!ended || !ended.createdBy) return;
    await tell(tx, [ended.createdBy], state === "done" ? "contacts.changed" : "contacts.change_failed", {
      id: ended.id,
      name: changeSummary(ended),
      href: `/contacts?${new URLSearchParams(Object.entries(paramsOfFilter(ended.filter as ContactFilter, "newest")).filter((e): e is [string, string] => typeof e[1] === "string")).toString()}`,
    });
  });
}

export function changeSummary(row: Pick<ContactChangeRow, "kind" | "matched" | "read" | "changed" | "state">): string {
  const words = CHANGE_WORDS[row.kind];
  if (row.state === "running") return `${words.doing} ${contactsWord(row.matched)}: ${figure(row.read)} done so far`;
  return `${contactsWord(row.changed)} ${words.done}`;
}

export async function recentChanges(dbx: DbOrTx, userId: string): Promise<ContactChangeRow[]> {
  return dbx
    .select()
    .from(contactChanges)
    .where(and(eq(contactChanges.createdBy, userId), sql`(${contactChanges.state} = 'running' OR ${contactChanges.finishedAt} > now() - interval '1 day')`))
    .orderBy(desc(contactChanges.createdAt))
    .limit(5);
}

export async function getChange(dbx: DbOrTx, id: string): Promise<ContactChangeRow | null> {
  const [row] = await dbx.select().from(contactChanges).where(eq(contactChanges.id, id)).limit(1);
  return row ?? null;
}
