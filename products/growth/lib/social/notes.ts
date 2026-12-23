import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { postNotes, posts, users } from "@/lib/db/schema";
import type { PostNoteKind } from "@/lib/db/schema/social";
import { newId } from "@/lib/ids";
import { tellPerson } from "@/lib/notifications/tell";
import { HEAD } from "@/lib/brand/head";
import { getPost } from "./posts";
import { snapshotOf } from "./share-snapshot";
import { POST_REFUSE } from "./words";

/**
 * A note is never in a rendition, never sent, never shown outside Growth. A comment from outside is in the same
 * thread and never shown back to its link.
 */

export const NOTE_LIMITS = { words: 2000, mentions: 10, perMinute: 30 } as const;

export const NOTE_REFUSE = {
  empty: "Write the note first.",
  long: `Keep a note under ${NOTE_LIMITS.words.toLocaleString("en-GB")} characters.`,
  mentions: `Mention at most ${NOTE_LIMITS.mentions} people in a note.`,
  notMember: `Only people who can use ${HEAD.name} can be mentioned: give their ids from list_members.`,
  fast: "That is a lot of notes at once: wait a minute, then add it.",
  notFound: "That note is not here any more.",
  author: "Only its author changes a note.",
  remove: `Only its author, or a person who can manage ${HEAD.name}, deletes a note.`,
  story: "A post's own story (an ask, a send-back) stays as it was.",
} as const;

export interface NoteView {
  id: string;
  kind: PostNoteKind;
  words: string;
  /** "A former member" once they are gone. */
  author: string;
  authorId: string | null;
  byAgent: boolean;
  mentions: Array<{ id: string; name: string }>;
  createdAt: Date;
  editedAt: Date | null;
  mayEdit: boolean;
  mayDelete: boolean;
  /** `author` is the name they gave. */
  outside?: { resolved: boolean; resolvedBy: string | null; earlierVersion: boolean; mayResolve: boolean };
}

const FORMER = "A former member";

export async function listNotes(dbx: DbOrTx, viewer: User, postId: string, limit = 200): Promise<NoteView[]> {
  // Read newest first with a limit, then put oldest first.
  const rows = (await dbx.select({ n: postNotes, name: users.name, kind: users.kind }).from(postNotes).leftJoin(users, eq(users.id, postNotes.authorId)).where(eq(postNotes.postId, postId)).orderBy(desc(postNotes.createdAt), desc(postNotes.id)).limit(limit)).reverse();
  const ids = [...new Set(rows.flatMap((r) => [...r.n.mentions, ...(r.n.resolvedBy ? [r.n.resolvedBy] : [])]))];
  // Read only where a comment from outside needs it.
  const post = rows.some((r) => r.n.kind === "outside") ? await getPost(dbx, viewer, postId) : null;
  const print = post ? snapshotOf(post).print : null;
  const mayAct = !!post && (!post.ownerId || post.ownerId === viewer.id || (canManage(viewer) && viewer.kind !== "agent"));
  const names = new Map(ids.length ? (await dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : []);
  return rows.map(({ n, name }) => ({
    id: n.id,
    kind: n.kind,
    words: n.words,
    author: n.kind === "outside" ? (n.outsideName ?? "Someone outside") : n.authorId ? name || "A member" : FORMER,
    authorId: n.authorId,
    byAgent: n.byAgent,
    mentions: n.mentions.map((id) => ({ id, name: names.get(id) ?? FORMER })),
    createdAt: n.createdAt,
    editedAt: n.editedAt,
    mayEdit: n.kind === "note" && !!n.authorId && n.authorId === viewer.id,
    mayDelete: n.kind === "outside" ? mayAct : n.kind === "note" && ((!!n.authorId && n.authorId === viewer.id) || (canManage(viewer) && viewer.kind !== "agent")),
    ...(n.kind === "outside" ? { outside: { resolved: !!n.resolvedAt, resolvedBy: n.resolvedBy ? (names.get(n.resolvedBy) ?? FORMER) : null, earlierVersion: n.aboutPrint !== print, mayResolve: mayAct } } : {}),
  }));
}

/** Never an assistant. */
export async function mentionable(dbx: DbOrTx): Promise<Array<{ id: string; name: string; email: string }>> {
  return dbx.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.kind, "person")).orderBy(asc(users.name));
}

export async function noteCounts(dbx: DbOrTx, postIds: readonly string[]): Promise<Map<string, number>> {
  if (!postIds.length) return new Map();
  const rows = await dbx.select({ postId: postNotes.postId }).from(postNotes).where(and(inArray(postNotes.postId, [...postIds]), inArray(postNotes.kind, ["note", "outside"])));
  const out = new Map<string, number>();
  for (const r of rows) out.set(r.postId, (out.get(r.postId) ?? 0) + 1);
  return out;
}

function readWords(raw: unknown): Refused | string {
  const words = typeof raw === "string" ? raw.trim() : "";
  if (!words) return { error: NOTE_REFUSE.empty };
  return words.length > NOTE_LIMITS.words ? { error: NOTE_REFUSE.long } : words;
}

/** Never an assistant, at most ten. */
async function readMentions(dbx: DbOrTx, raw: unknown): Promise<Refused | string[]> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return { error: NOTE_REFUSE.notMember };
  const ids = [...new Set(raw as string[])];
  if (ids.length > NOTE_LIMITS.mentions) return { error: NOTE_REFUSE.mentions };
  if (!ids.length) return [];
  const found = await dbx.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.kind, "person")));
  return found.length === ids.length ? ids : { error: NOTE_REFUSE.notMember };
}

const firstWords = (s: string) => (s.length > 140 ? `${s.slice(0, 139)}…` : s);

/** Never the note's own author. */
async function tellNote(tx: Tx, post: { id: string; name: string; createdBy: string | null }, by: User, words: string, mentions: readonly string[]): Promise<void> {
  const who = by.name || "An assistant";
  for (const id of mentions) {
    if (id === by.id) continue;
    await tellPerson(tx, id, { topic: "mentions", tone: "accent", title: `${who} mentioned you on "${post.name}"`, body: firstWords(words), href: `/posts/${post.id}#notes`, groupKey: `post-mention:${post.id}` });
  }
  if (post.createdBy && post.createdBy !== by.id && !mentions.includes(post.createdBy))
    await tellPerson(tx, post.createdBy, { topic: "mentions", tone: "neutral", title: `${who} left a note on "${post.name}"`, body: firstWords(words), href: `/posts/${post.id}#notes`, groupKey: `post-note:${post.id}` });
}

/** An assistant too. */
export async function addNote(db: Db, by: User, postId: string, input: { words: unknown; mentionIds?: unknown }, now: Date = new Date()): Promise<Refused | NoteView> {
  const post = await getPost(db, by, postId);
  if (!post) return { error: POST_REFUSE.notFound };
  const words = readWords(input.words);
  if (typeof words === "object") return words;
  const mentions = await readMentions(db, input.mentionIds);
  if ("error" in mentions) return mentions;
  if (!rateLimitInfo("growth-post-notes", by.id, { max: NOTE_LIMITS.perMinute, windowMs: 60_000 }).ok) return { error: NOTE_REFUSE.fast };
  const id = newId("pnt");
  await db.transaction(async (tx) => {
    await tx.insert(postNotes).values({ id, postId, kind: "note", authorId: by.id, byAgent: by.kind === "agent", words, mentions, createdAt: now });
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.note_added", targetType: "post", targetId: postId, meta: { mentions: mentions.length, ...(by.kind === "agent" ? { by_agent: true } : {}) } });
    await tellNote(tx, { id: postId, name: post.name, createdBy: post.createdBy }, by, words, mentions);
  });
  return (await listNotes(db, by, postId)).find((n) => n.id === id)!;
}

async function noteOf(dbx: DbOrTx, id: string) {
  const [row] = await dbx.select().from(postNotes).where(eq(postNotes.id, id)).limit(1);
  return row ?? null;
}

/** Its author only. Mentions added in the change are told. */
export async function editNote(db: Db, by: User, id: string, input: { words: unknown; mentionIds?: unknown }, now: Date = new Date()): Promise<Refused | NoteView> {
  const row = await noteOf(db, id);
  if (!row || !(await getPost(db, by, row.postId))) return { error: NOTE_REFUSE.notFound };
  if (row.kind !== "note") return { error: NOTE_REFUSE.story };
  if (row.authorId !== by.id) return { error: NOTE_REFUSE.author };
  const words = readWords(input.words);
  if (typeof words === "object") return words;
  const mentions = input.mentionIds === undefined ? row.mentions : await readMentions(db, input.mentionIds);
  if ("error" in mentions) return mentions;
  await db.transaction(async (tx) => {
    await tx.update(postNotes).set({ words, mentions, editedAt: now }).where(eq(postNotes.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.note_edited", targetType: "post", targetId: row.postId });
    const fresh = mentions.filter((m) => !row.mentions.includes(m));
    if (fresh.length) {
      const [p] = await tx.select({ id: posts.id, name: posts.name }).from(posts).where(eq(posts.id, row.postId));
      await tellNote(tx, { id: row.postId, name: p?.name ?? "", createdBy: null }, by, words, fresh);
    }
  });
  return (await listNotes(db, by, row.postId)).find((n) => n.id === id)!;
}

/** Never held. */
export async function deleteNote(db: Db, by: User, id: string): Promise<Refused | { deleted: string }> {
  const row = await noteOf(db, id);
  if (!row || !(await getPost(db, by, row.postId))) return { error: NOTE_REFUSE.notFound };
  if (row.kind === "outside") {
    // A comment from outside is erased by whoever may share the post, or a manager.
    const post = await getPost(db, by, row.postId);
    if (!post || !(!post.ownerId || post.ownerId === by.id || (canManage(by) && by.kind !== "agent"))) return { error: NOTE_REFUSE.remove };
  } else {
    if (row.kind !== "note") return { error: NOTE_REFUSE.story };
    if (row.authorId !== by.id && !(canManage(by) && by.kind !== "agent")) return { error: NOTE_REFUSE.remove };
  }
  await db.transaction(async (tx) => {
    await tx.delete(postNotes).where(eq(postNotes.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "post.note_deleted", targetType: "post", targetId: row.postId });
  });
  return { deleted: id };
}

/** In the release's transaction. */
export async function noteTheAsk(tx: Tx, postId: string, by: User, note: string | null, now: Date): Promise<void> {
  await tx.insert(postNotes).values({ id: newId("pnt"), postId, kind: "ask", authorId: by.id, byAgent: by.kind === "agent", words: note ?? "", createdAt: now });
}

export async function noteTheSendBack(tx: Tx, postId: string, by: User, reason: string, now: Date): Promise<void> {
  await tx.insert(postNotes).values({ id: newId("pnt"), postId, kind: "sent_back", authorId: by.id, words: reason, createdAt: now });
}

export async function notesPanel(dbx: DbOrTx, viewer: User, post: { id: string; releasedAt: Date | null; releasedByName: string | null; approvedByName: string | null; finishedAt: Date | null; state: string }) {
  const [notes, people] = await Promise.all([listNotes(dbx, viewer, post.id), mentionable(dbx)]);
  const events: Array<{ at: string; words: string }> = [];
  if (post.releasedAt) events.push({ at: post.releasedAt.toISOString(), words: `Released by ${post.approvedByName ?? post.releasedByName ?? "a person"}` });
  if (post.finishedAt && (post.state === "published" || post.state === "partly_published" || post.state === "failed")) events.push({ at: post.finishedAt.toISOString(), words: post.state === "published" ? "It went out" : post.state === "failed" ? "It did not go" : "It went out in part" });
  return {
    notes: notes.map((n) => ({ id: n.id, kind: n.kind, words: n.words, author: n.author, authorId: n.authorId, byAgent: n.byAgent, createdAt: n.createdAt.toISOString(), editedAt: n.editedAt?.toISOString() ?? null, mayEdit: n.mayEdit, mayDelete: n.mayDelete, outside: n.outside })),
    events,
    people: people.map((p) => ({ id: p.id, name: p.name || p.email, detail: p.email })),
  };
}
