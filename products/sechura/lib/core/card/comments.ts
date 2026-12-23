import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { assertCanWrite } from "@/lib/access/decision";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { DomainError } from "../errors";
import { normalise } from "../normalise";
import { isStorableText } from "../storable";
import { lockForWrite, type CommandContext } from "../records/commands";
import { appendRecordEvent } from "../records/events";
import { runWriteHooks } from "../records/hooks";
import type { Id, PrincipalKind } from "../types";
import { followsWhen } from "../preferences/keys";
import { notificationPrefsOf } from "../preferences/store";
import { principalCanRead, readableCard } from "./access";

export const COMMENT_MAX = 10_000;
export type CommentVisibility = "internal" | "client";

export interface CommentView {
  id: Id; eventId: number; authorId: Id; authorName: string;
  /** Empty once deleted: a deleted update's text is kept only in its history. */
  body: string;
  visibility: CommentVisibility; mentions: Id[]; createdAt: Date;
  /** Set on a reply: the update it answers (threads are one level deep). */
  parentId: Id | null;
  editedAt: Date | null;
  deletedAt: Date | null;
  /** Posted by an ai_step: always internal, and its links go to this origin only. */
  aiDraft?: boolean;
  /** Written by a client contact in the portal, so staff can tell at a glance. */
  fromClient: boolean;
}

/** The body stores ids only; the UI draws names. */
export const MENTION_RE = /<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/gi;

export function parseMentions(body: string): Id[] {
  const ids = new Set<Id>();
  for (const m of body.matchAll(MENTION_RE)) ids.add(m[1]!.toLowerCase());
  return [...ids];
}

/** Clients see client-visible comments only. */
export function visibilitiesFor(kind: PrincipalKind): CommentVisibility[] {
  return kind === "client" ? ["client"] : ["internal", "client"];
}

/**
 * No version bump: a comment doesn't change the record. A mention of someone who can't read the record is
 * dropped silently: refusing would tell the author about another person's access.
 */
export async function commentOnRecord(
  ctx: CommandContext, input: { recordId: Id; body: string; visibility: CommentVisibility; parentId?: Id | null },
): Promise<CommentView> {
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body) throw new DomainError("validation", "Write something first.", { field: "body" });
  if (!isStorableText(body)) throw new DomainError("validation", "That comment contains a character that can't be stored.", { field: "body" });
  if (body.length > COMMENT_MAX) throw new DomainError("validation", `Comments can be up to ${COMMENT_MAX} characters.`, { field: "body" });
  if (input.visibility !== "internal" && input.visibility !== "client")
    throw new DomainError("validation", "Visibility must be internal or client.", { field: "visibility" });

  const author = { id: ctx.actor.principal.id, name: ctx.actor.principal.name };

  const { scope, defs, rec, view } = await lockForWrite(ctx, input.recordId);
  assertCanWrite(scope, "comment", view, view);
  if (rec.row.archivedAt) throw new DomainError("validation", "This record is archived. Restore it first.");

  // A reply takes its update's visibility, so it can't widen (or narrow) who sees the thread. An update the
  // actor can't see answers exactly like one that doesn't exist.
  let visibility = input.visibility;
  let parentId: Id | null = null;
  if (input.parentId !== undefined && input.parentId !== null) {
    const parent = isUuid(input.parentId) ? await one<{ id: Id; parent_id: Id | null; visibility: CommentVisibility; deleted_at: unknown }>(ctx.tx, sql`
      SELECT id, parent_id, visibility, deleted_at FROM comment WHERE id = ${input.parentId} AND record_id = ${rec.row.id}`) : null;
    if (!parent || !visibilitiesFor(ctx.actor.principal.kind).includes(parent.visibility))
      throw new DomainError("validation", "That update isn't on this record.", { field: "parentId" });
    if (parent.parent_id) throw new DomainError("validation", "Reply to the update itself: threads are one level deep.", { field: "parentId" });
    if (parent.deleted_at) throw new DomainError("validation", "That update was deleted.", { field: "parentId" });
    parentId = parent.id;
    visibility = parent.visibility;
  }
  // An agent never writes to an outsider: its comments are always internal, and it can't reply in a thread
  // the client sees. A person shares it with the client if they choose.
  if (ctx.actor.principal.kind === "agent" && visibility === "client")
    throw new DomainError("forbidden", parentId
      ? "An agent can't reply in a thread the client sees: an agent's comments are internal. Post an internal update instead, and a person on the team can reply to the client."
      : "An agent's comments are internal: post this as an internal update (visibility \"internal\"), and a person on the team can share it with the client.");

  const mentions: Id[] = [];
  for (const id of parseMentions(body)) if (await principalCanRead(ctx.tx, defs, rec.row, id)) mentions.push(id);

  const eventId = await appendRecordEvent(ctx.tx, {
    workspaceId: rec.row.workspaceId, recordId: rec.row.id, boardId: rec.row.boardId, kind: "commented", actor: ctx.actor,
    cause: ctx.cause ?? "command", causeRef: ctx.causeRef ?? null, recordVersion: rec.row.version, fields: [],
  });
  const id = newId();
  const createdAt = ctx.now ?? new Date();
  await ctx.tx.execute(sql`
    INSERT INTO comment (id, workspace_id, record_id, event_id, author_id, body, visibility, mentions, created_at, parent_id)
    VALUES (${id}, ${rec.row.workspaceId}, ${rec.row.id}, ${eventId}, ${author.id}, ${body}, ${visibility},
            ${`{${mentions.join(",")}}`}::uuid[], ${createdAt.toISOString()}::timestamptz, ${parentId})`);
  // Unless the person turned that off, and never for a post made on their behalf. An agent keeps no
  // preferences: it follows what it replies on.
  const kind = ctx.actor.principal.kind;
  const follows = kind === "agent" ? !!parentId
    : (kind === "member" || kind === "guest") && !ctx.causeRef && followsWhen(await notificationPrefsOf(ctx.tx, author.id), "commented");
  if (follows) {
    await ctx.tx.execute(sql`
      INSERT INTO follower (record_id, principal_id, added_by) VALUES (${rec.row.id}, ${author.id}, ${author.id})
      ON CONFLICT DO NOTHING`);
  }
  await runWriteHooks(ctx.tx, {
    kind: "commented", actor: ctx.actor, record: rec.row, before: rec.row, eventId,
    touchedFieldIds: [], linkDelta: { added: [], removed: [] },
  });
  return {
    id, eventId, authorId: author.id, authorName: author.name, body,
    visibility, mentions, createdAt, parentId, editedAt: null, deletedAt: null,
    fromClient: author.id === ctx.actor.principal.id && ctx.actor.principal.kind === "client",
  };
}

export function commentViewFrom(c: Record<string, unknown>): CommentView {
  const deletedAt = toDate(c.deleted_at);
  return {
    id: c.id as Id, eventId: Number(c.event_id), authorId: c.author_id as Id, authorName: c.author_name as string,
    body: deletedAt ? "" : c.body as string, visibility: c.visibility as CommentVisibility,
    mentions: deletedAt ? [] : (c.mentions as Id[]) ?? [],
    createdAt: toDate(c.created_at)!, parentId: (c.parent_id as Id | null) ?? null, editedAt: toDate(c.edited_at), deletedAt,
    ...(c.ai_draft === true ? { aiDraft: true } : {}),
    fromClient: c.author_kind === "client",
  };
}

export async function listComments(tx: Tx, actor: Actor, recordId: Id): Promise<CommentView[]> {
  const { rec } = await readableCard(tx, actor, recordId);
  const vis = visibilitiesFor(actor.principal.kind);
  const r = await rows<Record<string, unknown>>(tx, sql`
    SELECT c.*, p.name AS author_name, p.kind AS author_kind FROM comment c JOIN principal p ON p.id = c.author_id
    WHERE c.record_id = ${rec.row.id} AND c.visibility = ANY(${`{${vis.join(",")}}`}::text[])
    ORDER BY c.created_at, c.id`);
  return r.map(commentViewFrom);
}

export interface MentionCandidate { id: Id; name: string; email: string | null }

/** Only people and agents who can read the record. `not_found` when the asker can't. */
export async function mentionCandidates(
  tx: Tx, actor: Actor, recordId: Id, query: string, opts: { limit?: number } = {},
): Promise<MentionCandidate[]> {
  const { defs, rec } = await readableCard(tx, actor, recordId);
  const limit = Math.min(Math.max(opts.limit ?? 8, 1), 20);
  const needle = normalise(query.trim());
  const people = await rows<MentionCandidate>(tx, sql`
    SELECT id, name, email FROM principal
    WHERE workspace_id = ${rec.row.workspaceId} AND deactivated_at IS NULL AND kind IN ('member','guest','agent')
    ORDER BY name, id`);
  const out: MentionCandidate[] = [];
  for (const p of people) {
    if (out.length === limit) break;
    if (needle && !normalise(p.name).includes(needle) && !normalise(p.email ?? "").includes(needle)) continue;
    if (await principalCanRead(tx, defs, rec.row, p.id)) out.push({ id: p.id, name: p.name, email: p.email });
  }
  return out;
}
