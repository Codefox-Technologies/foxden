import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { assertCanWrite, canReadRecord, recordAccessView } from "@/lib/access/decision";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { DomainError, notFound } from "../errors";
import { lockForWrite, type CommandContext, type Locked } from "../records/commands";
import { appendRecordEvent } from "../records/events";
import { runWriteHooks } from "../records/hooks";
import type { Id, ObjectTypeDef, RecordRow } from "../types";
import { readableCard, readerActor } from "./access";
import { COMMENT_MAX, commentViewFrom, parseMentions, visibilitiesFor, type CommentView } from "./comments";
import { countTasks, embeddedFiles, renderUpdate, setTask } from "./format";

/**
 * Each change to an update runs under the record's row lock and writes ONE `comment_changed` event plus
 * its `comment_change` row, then the write hooks. An update the actor can't see answers exactly like one
 * that doesn't exist.
 */

export const REACTIONS = ["thumbs_up", "heart", "party", "laugh", "wow", "sad", "eyes", "done"] as const;
export type Reaction = (typeof REACTIONS)[number];
export type ChangeAction = "edited" | "deleted" | "ticked" | "pinned" | "unpinned" | "reacted";

const PEOPLE_KINDS = ["member", "guest", "agent"];
const isAdmin = (a: Actor) => a.principal.kind === "member" && a.principal.role === "admin" && !a.principal.deactivatedAt;
const updateNotFound = () => notFound("update");

interface CommentRow {
  id: Id; record_id: Id; author_id: Id; body: string; visibility: "internal" | "client";
  parent_id: Id | null; deleted_at: unknown; mentions: Id[];
}

/** Lock order: record row, then the comment. */
async function lockComment(ctx: CommandContext, commentId: unknown): Promise<{ locked: Locked; c: CommentRow }> {
  if (!isUuid(commentId)) throw updateNotFound();
  const ref = await one<{ record_id: Id }>(ctx.tx, sql`
    SELECT record_id FROM comment WHERE id = ${commentId} AND workspace_id = ${ctx.actor.principal.workspaceId}`);
  if (!ref) throw updateNotFound();
  let locked: Locked;
  try {
    locked = await lockForWrite(ctx, ref.record_id);
  } catch (e) {
    if (e instanceof DomainError && e.code === "not_found") throw updateNotFound();
    throw e;
  }
  const c = await one<CommentRow>(ctx.tx, sql`
    SELECT id, record_id, author_id, body, visibility, parent_id, deleted_at, mentions FROM comment WHERE id = ${commentId} FOR UPDATE`);
  if (!c || !visibilitiesFor(ctx.actor.principal.kind).includes(c.visibility)) throw updateNotFound();
  return { locked, c };
}

function assertLive(locked: Locked, c: CommentRow) {
  if (locked.rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
  if (c.deleted_at) throw new DomainError("validation", "That update was deleted.");
}

async function changed(ctx: CommandContext, locked: Locked, commentId: Id, action: ChangeAction, beforeBody: string | null): Promise<number> {
  const row = locked.rec.row;
  const eventId = await appendRecordEvent(ctx.tx, {
    workspaceId: row.workspaceId, recordId: row.id, boardId: row.boardId, kind: "comment_changed", actor: ctx.actor,
    cause: ctx.cause ?? "command", causeRef: ctx.causeRef ?? null, recordVersion: row.version, fields: [],
  });
  await ctx.tx.execute(sql`
    INSERT INTO comment_change (event_id, comment_id, action, before_body) VALUES (${eventId}, ${commentId}, ${action}, ${beforeBody})`);
  await runWriteHooks(ctx.tx, {
    kind: "comment_changed", actor: ctx.actor, record: row, before: row, eventId,
    touchedFieldIds: [], linkDelta: { added: [], removed: [] }, cause: ctx.cause, causeRef: ctx.causeRef ?? null,
  });
  return eventId;
}

async function readerMentions(tx: Tx, defs: ObjectTypeDef, row: RecordRow, body: string): Promise<Id[]> {
  const out: Id[] = [];
  const scope = new ReaderMemo(tx, defs, row);
  for (const id of parseMentions(body)) if (await scope.canRead(id)) out.push(id);
  return out;
}

/** Its author only. The old text goes to the update's history. */
export async function editComment(ctx: CommandContext, input: { commentId: Id; body: string }): Promise<CommentView> {
  const body = typeof input.body === "string" ? input.body.trim() : "";
  const { locked, c } = await lockComment(ctx, input.commentId);
  assertCanWrite(locked.scope, "comment", locked.view, locked.view);
  assertLive(locked, c);
  if (c.author_id !== ctx.actor.principal.id) throw new DomainError("forbidden", "Only the person who wrote an update can edit it.");
  if (!body) throw new DomainError("validation", "Write something first.", { field: "body" });
  if (body.length > COMMENT_MAX) throw new DomainError("validation", `Comments can be up to ${COMMENT_MAX} characters.`, { field: "body" });
  if (body === c.body) return (await readComment(ctx.tx, c.id))!;
  const mentions = await readerMentions(ctx.tx, locked.defs, locked.rec.row, body);
  await ctx.tx.execute(sql`
    UPDATE comment SET body = ${body}, mentions = ${`{${mentions.join(",")}}`}::uuid[], edited_at = ${(ctx.now ?? new Date()).toISOString()}::timestamptz
    WHERE id = ${c.id}`);
  await changed(ctx, locked, c.id, "edited", c.body);
  return (await readComment(ctx.tx, c.id))!;
}

/**
 * Its author, or an admin. The text is kept only in the history (admins); everyone sees that an update was
 * deleted. Its replies stay; a deleted pinned update is unpinned.
 */
export async function deleteComment(ctx: CommandContext, input: { commentId: Id }): Promise<void> {
  const { locked, c } = await lockComment(ctx, input.commentId);
  assertCanWrite(locked.scope, "comment", locked.view, locked.view);
  assertLive(locked, c);
  if (c.author_id !== ctx.actor.principal.id && !isAdmin(ctx.actor))
    throw new DomainError("forbidden", "Only the person who wrote an update, or a manager, can delete it.");
  await ctx.tx.execute(sql`
    UPDATE comment SET deleted_at = ${(ctx.now ?? new Date()).toISOString()}::timestamptz, deleted_by = ${ctx.actor.principal.id} WHERE id = ${c.id}`);
  await ctx.tx.execute(sql`DELETE FROM comment_reaction WHERE comment_id = ${c.id}`);
  await ctx.tx.execute(sql`DELETE FROM comment_pin WHERE comment_id = ${c.id}`);
  await changed(ctx, locked, c.id, "deleted", c.body);
}

/** Anyone who can comment. */
export async function tickChecklistItem(ctx: CommandContext, input: { commentId: Id; index: number; done: boolean }): Promise<CommentView> {
  const { locked, c } = await lockComment(ctx, input.commentId);
  assertCanWrite(locked.scope, "comment", locked.view, locked.view);
  assertLive(locked, c);
  const index = Number(input.index);
  if (!Number.isSafeInteger(index) || index < 0 || index >= countTasks(c.body))
    throw new DomainError("validation", "That checklist item isn't in this update.", { field: "index" });
  const body = setTask(c.body, index, !!input.done)!;
  if (body !== c.body) {
    await ctx.tx.execute(sql`UPDATE comment SET body = ${body} WHERE id = ${c.id}`);
    await changed(ctx, locked, c.id, "ticked", c.body);
  }
  return (await readComment(ctx.tx, c.id))!;
}

/** Needs edit rights on the record. One pin per record; replies can't be pinned. */
export async function pinComment(ctx: CommandContext, input: { commentId: Id }): Promise<void> {
  const { locked, c } = await lockComment(ctx, input.commentId);
  assertCanWrite(locked.scope, "update", locked.view, locked.view);
  assertLive(locked, c);
  if (c.parent_id) throw new DomainError("validation", "Pin the update itself, not a reply.");
  const current = await one<{ comment_id: Id }>(ctx.tx, sql`SELECT comment_id FROM comment_pin WHERE record_id = ${c.record_id}`);
  if (current?.comment_id === c.id) return;
  await ctx.tx.execute(sql`
    INSERT INTO comment_pin (record_id, comment_id, pinned_by, pinned_at)
    VALUES (${c.record_id}, ${c.id}, ${ctx.actor.principal.id}, ${(ctx.now ?? new Date()).toISOString()}::timestamptz)
    ON CONFLICT (record_id) DO UPDATE SET comment_id = EXCLUDED.comment_id, pinned_by = EXCLUDED.pinned_by, pinned_at = EXCLUDED.pinned_at`);
  if (PEOPLE_KINDS.includes(ctx.actor.principal.kind)) {
    await ctx.tx.execute(sql`
      INSERT INTO follower (record_id, principal_id, added_by) VALUES (${c.record_id}, ${ctx.actor.principal.id}, ${ctx.actor.principal.id})
      ON CONFLICT DO NOTHING`);
  }
  await changed(ctx, locked, c.id, "pinned", null);
}

export async function unpinComment(ctx: CommandContext, input: { recordId: Id }): Promise<void> {
  const locked = await lockForWrite(ctx, input.recordId);
  assertCanWrite(locked.scope, "update", locked.view, locked.view);
  if (locked.rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");
  const pin = await one<{ comment_id: Id; visibility: string }>(ctx.tx, sql`
    SELECT p.comment_id, c.visibility FROM comment_pin p JOIN comment c ON c.id = p.comment_id WHERE p.record_id = ${locked.rec.row.id}`);
  if (!pin || !visibilitiesFor(ctx.actor.principal.kind).includes(pin.visibility as "internal")) return;
  await ctx.tx.execute(sql`DELETE FROM comment_pin WHERE record_id = ${locked.rec.row.id}`);
  await changed(ctx, locked, pin.comment_id, "unpinned", null);
}

/** Anyone who can comment. Reactions never notify. */
export async function toggleReaction(ctx: CommandContext, input: { commentId: Id; emoji: string }): Promise<{ on: boolean }> {
  if (!(REACTIONS as readonly string[]).includes(input.emoji)) throw new DomainError("validation", "Pick one of the offered reactions.", { field: "emoji" });
  const { locked, c } = await lockComment(ctx, input.commentId);
  assertCanWrite(locked.scope, "comment", locked.view, locked.view);
  assertLive(locked, c);
  const removed = await rows(ctx.tx, sql`
    DELETE FROM comment_reaction WHERE comment_id = ${c.id} AND principal_id = ${ctx.actor.principal.id} AND emoji = ${input.emoji} RETURNING 1`);
  if (!removed.length) {
    await ctx.tx.execute(sql`
      INSERT INTO comment_reaction (comment_id, principal_id, emoji) VALUES (${c.id}, ${ctx.actor.principal.id}, ${input.emoji})`);
  }
  await changed(ctx, locked, c.id, "reacted", null);
  return { on: !removed.length };
}

/** Only for people the record is readable to; never an event. */
export async function markRecordSeen(tx: Tx, actor: Actor, recordId: Id, now = new Date()): Promise<void> {
  const { rec } = await readableCard(tx, actor, recordId);
  if (!["member", "guest"].includes(actor.principal.kind)) return;
  await tx.execute(sql`
    INSERT INTO record_seen (record_id, principal_id, seen_at) VALUES (${rec.row.id}, ${actor.principal.id}, ${now.toISOString()}::timestamptz)
    ON CONFLICT (record_id, principal_id) DO UPDATE SET seen_at = GREATEST(record_seen.seen_at, EXCLUDED.seen_at)`);
}

async function readComment(tx: Tx, id: Id): Promise<CommentView | null> {
  const c = await one<Record<string, unknown>>(tx, sql`
    SELECT c.*, p.name AS author_name, p.kind AS author_kind FROM comment c JOIN principal p ON p.id = c.author_id WHERE c.id = ${id}`);
  return c ? commentViewFrom(c) : null;
}

class ReaderMemo {
  private seen = new Map<Id, boolean>();
  constructor(private tx: Tx, private defs: ObjectTypeDef, private row: RecordRow) {}
  async canRead(id: Id): Promise<boolean> {
    let ok = this.seen.get(id);
    if (ok === undefined) {
      const who = await readerActor(this.tx, this.row.workspaceId, id);
      ok = !!who && canReadRecord(await loadAccessScope(this.tx, who), recordAccessView(this.defs, this.row));
      this.seen.set(id, ok);
    }
    return ok;
  }
}

export interface PersonRef { id: Id; name: string }
export interface ReactionView { emoji: Reaction; count: number; mine: boolean; people: PersonRef[] }
export interface UpdateView extends CommentView {
  html: string;
  reactions: ReactionView[];
  /** Internal readers who opened the record since; null for client viewers and for replies. */
  seenBy: PersonRef[] | null;
  canEdit: boolean;
  canDelete: boolean;
  replies: UpdateView[];
}
export interface UpdatesView {
  /** Newest first; each with its replies, oldest first. */
  updates: UpdateView[];
  pinnedId: Id | null;
  /** May comment, react, reply and tick checklists. */
  canComment: boolean;
  /** May pin and unpin (edit rights). */
  canPin: boolean;
  /** May read edit history (admins). */
  canSeeHistory: boolean;
}

/**
 * Nobody is named who the viewer couldn't see: only active people who can read the record NOW, and counts
 * are of exactly those people. Clients see client-visible updates only, never seen-by, and no one's name
 * on a reaction but their own.
 */
export async function listUpdates(tx: Tx, actor: Actor, recordId: Id): Promise<UpdatesView> {
  const { scope, defs, rec } = await readableCard(tx, actor, recordId);
  const view = recordAccessView(defs, rec.row);
  const can = (action: "comment" | "update") => {
    try { assertCanWrite(scope, action, view, view); return !rec.row.archivedAt; } catch { return false; }
  };
  const isClient = actor.principal.kind === "client";
  const vis = visibilitiesFor(actor.principal.kind);
  const raw = await rows<Record<string, unknown>>(tx, sql`
    SELECT c.*, p.name AS author_name, p.kind AS author_kind FROM comment c JOIN principal p ON p.id = c.author_id
    LEFT JOIN comment pc ON pc.id = c.parent_id
    WHERE c.record_id = ${rec.row.id} AND c.visibility = ANY(${`{${vis.join(",")}}`}::text[])
      AND (pc.id IS NULL OR pc.visibility = ANY(${`{${vis.join(",")}}`}::text[]))
    ORDER BY c.created_at, c.id`);
  const comments = raw.map(commentViewFrom);
  const ids = comments.map((c) => c.id);

  const memo = new ReaderMemo(tx, defs, rec.row);
  const people = new Map<Id, { name: string; kind: string; active: boolean }>();
  const person = async (id: Id) => {
    const p = people.get(id);
    if (p !== undefined) return p;
    const r = await one<{ name: string; kind: string; deactivated_at: unknown }>(tx, sql`
      SELECT name, kind, deactivated_at FROM principal WHERE id = ${id} AND workspace_id = ${rec.row.workspaceId}`);
    const v = r ? { name: r.name, kind: r.kind, active: !r.deactivated_at } : { name: "", kind: "", active: false };
    people.set(id, v);
    return v;
  };
  /** An active person who can read the record now. */
  const visible = async (id: Id) => {
    const p = await person(id);
    return p.active && PEOPLE_KINDS.includes(p.kind) && (await memo.canRead(id));
  };

  const mentionIds = new Set(comments.flatMap((c) => parseMentions(c.body)));
  const names = new Map<Id, string>();
  for (const id of mentionIds) {
    const p = await person(id);
    if (PEOPLE_KINDS.includes(p.kind)) names.set(id, p.name);
  }
  const embedded = new Set(comments.flatMap((c) => embeddedFiles(c.body)));
  const allowedFiles = new Set<Id>();
  if (embedded.size) {
    for (const f of await rows<{ id: Id }>(tx, sql`
      SELECT id FROM file WHERE record_id = ${rec.row.id} AND content_type LIKE 'image/%'
        AND id = ANY(${`{${[...embedded].join(",")}}`}::uuid[])`)) allowedFiles.add(f.id);
  }

  const reactions = new Map<Id, ReactionView[]>();
  if (ids.length) {
    const byComment = new Map<Id, Map<Reaction, ReactionView>>();
    for (const r of await rows<{ comment_id: Id; principal_id: Id; emoji: Reaction }>(tx, sql`
      SELECT comment_id, principal_id, emoji FROM comment_reaction WHERE comment_id = ANY(${`{${ids.join(",")}}`}::uuid[])
      ORDER BY created_at, principal_id`)) {
      const mine = r.principal_id === actor.principal.id;
      if (!mine && !(await visible(r.principal_id))) continue;
      const m = byComment.get(r.comment_id) ?? new Map<Reaction, ReactionView>();
      const v = m.get(r.emoji) ?? { emoji: r.emoji, count: 0, mine: false, people: [] };
      v.count++;
      if (mine) v.mine = true;
      if (mine || !isClient) v.people.push({ id: r.principal_id, name: (await person(r.principal_id)).name });
      m.set(r.emoji, v);
      byComment.set(r.comment_id, m);
    }
    for (const [cid, m] of byComment) reactions.set(cid, REACTIONS.filter((e) => m.has(e)).map((e) => m.get(e)!));
  }

  const seen: Array<{ id: Id; at: Date }> = [];
  if (!isClient) {
    for (const s of await rows<{ principal_id: Id; seen_at: unknown }>(tx, sql`
      SELECT principal_id, seen_at FROM record_seen WHERE record_id = ${rec.row.id} ORDER BY seen_at DESC, principal_id`)) {
      const p = await person(s.principal_id);
      if (p.active && ["member", "guest"].includes(p.kind) && (await memo.canRead(s.principal_id))) seen.push({ id: s.principal_id, at: toDate(s.seen_at)! });
    }
  }

  const canComment = can("comment");
  const me = actor.principal.id;
  const toView = (c: CommentView): UpdateView => ({
    ...c,
    html: c.deletedAt ? "" : renderUpdate(c.body, { names, allowedFiles, ...(c.aiDraft ? { localLinksOnly: true } : {}) }),
    reactions: c.deletedAt ? [] : reactions.get(c.id) ?? [],
    seenBy: isClient || c.parentId ? null
      : seen.filter((s) => s.id !== c.authorId && s.at >= c.createdAt).map((s) => ({ id: s.id, name: people.get(s.id)!.name })),
    canEdit: canComment && !c.deletedAt && c.authorId === me,
    canDelete: canComment && !c.deletedAt && (c.authorId === me || isAdmin(actor)),
    replies: [],
  });
  const top = new Map<Id, UpdateView>();
  const out: UpdateView[] = [];
  for (const c of comments) {
    if (c.parentId) continue;
    const v = toView(c);
    top.set(c.id, v);
    out.push(v);
  }
  for (const c of comments) if (c.parentId) top.get(c.parentId)?.replies.push(toView(c));
  // A deleted update with no replies left to show leaves nothing behind.
  const shown = out.filter((u) => !u.deletedAt || u.replies.length).reverse();

  const pin = await one<{ comment_id: Id }>(tx, sql`SELECT comment_id FROM comment_pin WHERE record_id = ${rec.row.id}`);
  return {
    updates: shown,
    pinnedId: pin && top.has(pin.comment_id) ? pin.comment_id : null,
    canComment,
    canPin: can("update"),
    canSeeHistory: isAdmin(actor),
  };
}

export interface RevisionView { action: "edited" | "ticked" | "deleted"; body: string; byName: string; at: Date }

/** For admins, newest first. `not_found` when the update isn't visible to them. */
export async function commentHistory(tx: Tx, actor: Actor, commentId: Id): Promise<{ current: string | null; revisions: RevisionView[] }> {
  if (!isUuid(commentId)) throw updateNotFound();
  const ref = await one<{ record_id: Id; visibility: string; body: string; deleted_at: unknown }>(tx, sql`
    SELECT record_id, visibility, body, deleted_at FROM comment WHERE id = ${commentId} AND workspace_id = ${actor.principal.workspaceId}`);
  if (!ref) throw updateNotFound();
  try {
    await readableCard(tx, actor, ref.record_id);
  } catch {
    throw updateNotFound();
  }
  if (!visibilitiesFor(actor.principal.kind).includes(ref.visibility as "internal")) throw updateNotFound();
  if (!isAdmin(actor)) throw new DomainError("forbidden", "Only a manager can see an update's edit history.");
  const revisions = await rows<{ action: RevisionView["action"]; before_body: string; name: string; created_at: unknown }>(tx, sql`
    SELECT cc.action, cc.before_body, p.name, e.created_at FROM comment_change cc
    JOIN record_event e ON e.id = cc.event_id JOIN principal p ON p.id = e.principal_id
    WHERE cc.comment_id = ${commentId} AND cc.before_body IS NOT NULL ORDER BY cc.event_id DESC`);
  return {
    current: ref.deleted_at ? null : ref.body,
    revisions: revisions.map((r) => ({ action: r.action, body: r.before_body, byName: r.name, at: toDate(r.created_at)! })),
  };
}
