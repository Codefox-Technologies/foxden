import { sql } from "drizzle-orm";
import { loadAccessScope } from "@/lib/access/boards";
import { fieldHidden, fieldReadOnly } from "@/lib/access/decision";
import { DomainError } from "../errors";
import { one, rows } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { objectStore } from "@/lib/storage";
import { loadTypeDefs } from "../defs";
import { fieldType, isComputed } from "../fields/registry";
import { commentOnRecord, listComments, MENTION_RE } from "../card/comments";
import type { Id, RecordRow } from "../types";
import { createRecord, lockForWrite, updateRecord, type CommandContext } from "./commands";
import { lockBoardOrder, neighbourRank } from "./order";
import { rankBetween } from "./rank";
import { getRecord } from "./read";
import { copyAiMarks } from "@/lib/ai/step/marks";

/**
 * An ordinary create by the person duplicating, everything read through access, so a copy never carries
 * anything its maker can't see.
 * - Unique fields are cleared and named in `cleared`; an AI-written mark is copied with its value.
 * - Link targets are never copied, only linked when READABLE.
 * - Files get new rows over a server-side copy of the bytes.
 * - Copied updates are the maker's own, headed with who wrote them; mentions become plain names, so nobody
 * is notified again.
 * Not copied: time entries, approvals, SLA clocks, history, followers.
 */
export interface DuplicateOptions {
  recordId: Id;
  withUpdates?: boolean;
  board?: string;
  /** Overrides the copy's title. */
  keepTitle?: boolean;
  /** Set on the copy instead of the source's. */
  set?: Record<string, unknown>;
  /** Undefined = the source's own. */
  parentId?: Id | null;
  /**
   * Sub-items included, shared down the recursion: the batch limits count records written, not records
   * selected.
   */
  budget?: CopyBudget;
  /** Sub-items that sat on `from` are made on `to`. */
  follow?: { from: Id; to: string };
}

export interface CopyBudget { left: number }

export const TOO_MANY_TO_COPY = "With its sub-items, that's more records than one copy can make at once. Copy fewer, or its sub-items separately.";

export interface DuplicateResult { record: RecordRow; cleared: string[]; children: number }

const COPY_SUFFIX = " (copy)";
// A copy starts with no votes, and "changed by" is written as the copy is made.
const SKIP_TYPES = new Set(["file", "signature", "button", "time_tracking", "vote", "changed_by"]);

export async function duplicateRecord(ctx: CommandContext, opts: DuplicateOptions): Promise<DuplicateResult> {
  const { tx, actor } = ctx;
  const scope = await loadAccessScope(tx, actor);
  const src = await getRecord(tx, actor, opts.recordId, scope);
  const defs = await loadTypeDefs(tx, src.record.objectTypeId);
  const values: Record<string, unknown> = {};
  const cleared: string[] = [];
  const files: Array<{ key: string; ids: Id[] }> = [];
  for (const f of defs.fields) {
    if (f.archivedAt || f.conversionId || isComputed(f) || fieldType(f.type).storage === "none") continue;
    // A field read-only for the person keeps its default on the copy, and they are told it wasn't copied.
    if (fieldHidden(scope, f.id)) continue;
    if (fieldReadOnly(scope, f.id)) {
      const v = f.options.inverseOf ? null : fieldType(f.type).storage === "link" ? src.links[f.key] : src.record.values[f.key];
      if (v !== null && v !== undefined && !(Array.isArray(v) && !v.length)) cleared.push(f.name);
      continue;
    }
    if (fieldType(f.type).storage === "link") {
      if (f.options.inverseOf) continue;
      const targets = (src.links[f.key] ?? []).map((l) => l.id);
      if (targets.length) values[f.key] = targets;
      continue;
    }
    const v = src.record.values[f.key];
    if (v === null || v === undefined || (Array.isArray(v) && !v.length)) {
      // Omission would reapply a default, including the first open status.
      if (!SKIP_TYPES.has(f.type) && (f.type === "status" || f.defaultValue != null)) values[f.key] = v ?? null;
      continue;
    }
    if (f.type === "file") { files.push({ key: f.key, ids: v as Id[] }); continue; }
    if (SKIP_TYPES.has(f.type)) continue;
    if (f.isUnique) { cleared.push(f.name); continue; }
    values[f.key] = v;
  }
  Object.assign(values, opts.set ?? {});
  const title = opts.keepTitle ? src.record.title : `${src.record.title.slice(0, 500 - COPY_SUFFIX.length)}${COPY_SUFFIX}`;
  const c: CommandContext = { ...ctx, causeRef: `duplicate:${src.record.id}` };
  if (opts.budget) {
    if (opts.budget.left <= 0) throw new DomainError("validation", TOO_MANY_TO_COPY);
    opts.budget.left -= 1;
  }
  const board = opts.board ?? (opts.follow && src.record.boardId === opts.follow.from ? opts.follow.to : src.record.boardId);
  // A top-level item copied on its own board lands just below it; anything else goes to the end. Read under
  // the board's order lock. Not for a sub-item: createRecord takes the hierarchy lock before the order lock,
  // and the other way round could deadlock.
  let place: { rank: string } | undefined;
  if (board === src.record.boardId && opts.parentId === undefined && !src.record.parentId && src.record.rank) {
    await lockBoardOrder(tx, board);
    place = { rank: rankBetween(src.record.rank, await neighbourRank(tx, defs, board, src.record.rank, "after")) };
  }
  const made = await createRecord(c, {
    board, title,
    parentId: opts.parentId !== undefined ? opts.parentId : src.record.parentId, values,
    ...(place ? { place } : {}),
  });
  let record = made;
  // An AI-written value's copy carries its mark (not `set`'s values).
  const copied = Object.keys(values).filter((k) => !opts.set || !(k in opts.set));
  if (copied.length) {
    const created = await one<{ id: string }>(tx, sql`SELECT id::text FROM record_event WHERE record_id = ${made.id} AND kind = 'created'`);
    if (created) await copyAiMarks(tx, { workspaceId: actor.principal.workspaceId, from: src.record.id, to: made.id, keys: copied, eventId: Number(created.id) });
  }

  // A file row owns its storage key: nothing may delete bytes another row uses.
  if (files.length) {
    await lockForWrite(c, made.id);
    const store = objectStore();
    const set: Record<string, unknown> = {};
    for (const { key, ids } of files) {
      const copies: Id[] = [];
      for (const fid of ids) {
        const f = await one<{ storage_key: string }>(tx, sql`SELECT storage_key FROM file WHERE id = ${fid} AND record_id = ${src.record.id}`);
        if (!f) continue;
        const id = newId();
        await store.put(`files/${id}`, await store.get(f.storage_key));
        await tx.execute(sql`
          INSERT INTO file (id, workspace_id, record_id, field_id, name, content_type, size_bytes, sha256, storage_key, uploaded_by, created_at)
          SELECT ${id}, workspace_id, ${made.id}, field_id, name, content_type, size_bytes, sha256, ${`files/${id}`}, ${actor.principal.id}, now()
          FROM file WHERE id = ${fid}`);
        copies.push(id);
      }
      if (copies.length) set[key] = copies;
    }
    if (Object.keys(set).length) record = await updateRecord(c, { recordId: made.id, set });
  }

  if (opts.withUpdates) await copyUpdates(c, src.record, made.id);

  let children = 0;
  for (const child of src.children) {
    const r = await duplicateRecord(ctx, {
      recordId: child.id, withUpdates: opts.withUpdates, keepTitle: true, parentId: made.id, budget: opts.budget,
      follow: board !== src.record.boardId ? { from: src.record.boardId, to: board } : opts.follow,
    });
    children += 1 + r.children;
  }
  return { record, cleared, children };
}

async function copyUpdates(ctx: CommandContext, src: RecordRow, to: Id): Promise<void> {
  const list = (await listComments(ctx.tx, ctx.actor, src.id)).filter((c) => !c.deletedAt);
  if (!list.length) return;
  const names = new Map((await rows<{ id: Id; name: string }>(ctx.tx, sql`
    SELECT id, name FROM principal WHERE workspace_id = ${ctx.actor.principal.workspaceId}`)).map((p) => [p.id, p.name]));
  const when = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const mapped = new Map<Id, Id>();
  for (const c of list) {
    if (c.parentId && !mapped.has(c.parentId)) continue; // Its update wasn't copied
    const body = c.body.replace(MENTION_RE, (_m, id: string) => `@${names.get(id.toLowerCase()) ?? "someone"}`);
    const head = `${c.authorName}, ${when(c.createdAt)} (copied from ${src.displayId}):\n\n`;
    // The copies are the actor's own comments, so an agent's are internal.
    const made = await commentOnRecord(ctx, {
      recordId: to, visibility: ctx.actor.principal.kind === "agent" ? "internal" : c.visibility,
      body: (head + body).slice(0, 10_000), parentId: c.parentId ? mapped.get(c.parentId)! : null,
    });
    // A model's draft stays one when copied (marked, internal, local links only).
    if (c.aiDraft) await ctx.tx.execute(sql`UPDATE comment SET ai_draft = true WHERE id = ${made.id}`);
    mapped.set(c.id, made.id);
  }
}
