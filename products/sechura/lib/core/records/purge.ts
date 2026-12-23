import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { assertCanWrite, canReadRecord, recordAccessView } from "@/lib/access/decision";
import { recordSecurityEvent } from "@/lib/audit/security";
import { one, rows } from "@/lib/db/tx";
import { corsacConnection } from "@/lib/signatures/corsac";
import { THUMB_EDGE } from "../card/thumbs";
import { invalidateComputed } from "../computed/invalidate";
import { loadTypeDefsForWrite } from "../defs";
import { DomainError } from "../errors";
import type { Id } from "../types";
import { lockForWrite, lockHierarchy, type CommandContext } from "./commands";
import { loadRecords } from "./rows";

/**
 * Deletes an archived record for good, with its sub-items. Irreversible, so narrow on purpose: a manager
 * in the app only, never a machine; the current title typed exactly; every record in the tree archived and
 * readable by them; audited with the board and display id, never the title.
 * What it leaves is a tombstone per record (0090). Object cleanup is enqueued in the same transaction, so
 * the worker sees keys only after commit.
 */

export const PURGE_ADMIN_ONLY = "Only a manager can delete a record for good, from the app.";
export const PURGE_ARCHIVE_FIRST = "Only an archived record can be deleted for good. Archive it first.";
export const PURGE_CONFIRM = "Type the record's title exactly to confirm.";
export const PURGE_HIDDEN_CHILD = "It has sub-items you can't see, so it can't be deleted.";

export interface PurgeInput { recordId: Id; confirmTitle: string }
export interface PurgeResult { deleted: Array<{ id: Id; displayId: string }> }

export function mayPurge(actor: Actor): boolean {
  const p = actor.principal;
  return actor.channel === "ui" && p.kind === "member" && p.role === "admin" && !p.deactivatedAt;
}

interface Node { id: Id; typeId: Id; depth: number }

/** Checked: admin, readable, archived, its title. Root first. */
async function tree(ctx: CommandContext, input: PurgeInput) {
  if (!mayPurge(ctx.actor)) throw new DomainError("forbidden", PURGE_ADMIN_ONLY);
  const manager = await one(ctx.tx, sql`
    SELECT id FROM principal WHERE id = ${ctx.actor.principal.id} AND workspace_id = ${ctx.actor.principal.workspaceId}
      AND role = 'admin' AND kind = 'member' AND deactivated_at IS NULL FOR SHARE`);
  if (!manager) throw new DomainError("forbidden", PURGE_ADMIN_ONLY);
  const { scope, rec, view } = await lockForWrite(ctx, input.recordId, () => lockHierarchy(ctx.tx, ctx.actor.principal.workspaceId));
  if (!rec.row.archivedAt) throw new DomainError("validation", PURGE_ARCHIVE_FIRST);
  assertCanWrite(scope, "archive", view, view);
  if (input.confirmTitle !== rec.row.title) throw new DomainError("validation", PURGE_CONFIRM, { field: "confirmTitle" });
  const nodes = await rows<{ id: Id; object_type_id: Id; depth: number }>(ctx.tx, sql`
    WITH RECURSIVE t AS (
      SELECT id, object_type_id, 0 AS depth FROM record_index WHERE id = ${rec.row.id}
      UNION ALL
      SELECT c.id, c.object_type_id, t.depth + 1 FROM record_index c JOIN t ON c.parent_id = t.id WHERE t.depth < 4
    ) SELECT t.id, t.object_type_id, t.depth FROM t JOIN record_index i ON i.id = t.id
       ORDER BY t.depth, t.id FOR UPDATE OF i`);
  return { scope, root: rec.row, nodes: nodes.map((n): Node => ({ id: n.id, typeId: n.object_type_id, depth: n.depth })) };
}

/** One the actor can't read refuses the whole delete. */
async function loadTree(ctx: CommandContext, scope: Awaited<ReturnType<typeof tree>>["scope"], nodes: Node[]) {
  const out: Array<{ id: Id; typeId: Id; boardId: Id; parentId: Id | null; displayId: string; archived: boolean }> = [];
  const byType = new Map<Id, Id[]>();
  for (const n of nodes) byType.set(n.typeId, [...(byType.get(n.typeId) ?? []), n.id]);
  for (const [typeId, ids] of byType) {
    const defs = await loadTypeDefsForWrite(ctx.tx, typeId);
    const recs = await loadRecords(ctx.tx, defs, ids, { lock: true });
    if (recs.length !== ids.length) throw new DomainError("validation", PURGE_HIDDEN_CHILD);
    for (const r of recs) {
      if (!canReadRecord(scope, recordAccessView(defs, r.row))) throw new DomainError("validation", PURGE_HIDDEN_CHILD);
      const view = recordAccessView(defs, r.row);
      assertCanWrite(scope, "archive", view, view);
      out.push({ id: r.row.id, typeId, boardId: r.row.boardId, parentId: r.row.parentId, displayId: r.row.displayId, archived: !!r.row.archivedAt });
    }
  }
  return out;
}

export async function purgeRecord(ctx: CommandContext, input: PurgeInput): Promise<PurgeResult> {
  const { tx, actor } = ctx;
  const ws = actor.principal.workspaceId;
  const { scope, root, nodes } = await tree(ctx, input);
  const all = [{ id: root.id, typeId: nodes[0]!.typeId, boardId: root.boardId, parentId: root.parentId, displayId: root.displayId, archived: true },
    ...(await loadTree(ctx, scope, nodes.slice(1)))];
  if (all.some((r) => !r.archived)) throw new DomainError("validation", "Archive all sub-items before deleting this record.");
  const ids = `{${all.map((r) => r.id).join(",")}}`;
  // What is out for signature could still be signed with nobody here told, and no way left to take it back.
  if (corsacConnection() && (await one(tx, sql`SELECT 1 FROM record_signature WHERE record_id = ANY(${ids}::uuid[]) AND status IN ('sending', 'sent') LIMIT 1`)))
    throw new DomainError("validation", "A document from this record is still out for signature. Cancel it on the record first.");

  const edges = await rows<{ field_id: Id; from_record: Id; to_record: Id }>(tx, sql`
    SELECT field_id, from_record, to_record FROM record_link WHERE from_record = ANY(${ids}::uuid[]) OR to_record = ANY(${ids}::uuid[])`);
  const files = await rows<{ id: Id; storage_key: string }>(tx, sql`SELECT id, storage_key FROM file WHERE record_id = ANY(${ids}::uuid[])`);
  const docs = await rows<{ storage_key: string | null }>(tx, sql`SELECT storage_key FROM rendered_document WHERE record_id = ANY(${ids}::uuid[])`);

  // Approvals are the one record-owned history that doesn't cascade: children first.
  for (const t of ["approval_vote", "approval_assignment", "approval_link", "approval_step", "approval_generation"])
    await tx.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE approval_id IN (SELECT id FROM approval WHERE record_id = ANY(${ids}::uuid[]))`);
  await tx.execute(sql`DELETE FROM approval WHERE record_id = ANY(${ids}::uuid[])`);

  // Before the delete: the dirty marks of the records going cascade with them; the rest recalculate after.
  const gone = new Set(all.map((r) => r.id));
  const kept = edges.filter((e) => !gone.has(e.from_record) || !gone.has(e.to_record));
  if (kept.length) await invalidateComputed(tx, ws, [], { edges: kept.map((e) => ({ fieldId: e.field_id, from: e.from_record, to: e.to_record })) });

  for (const r of all) {
    await tx.execute(sql`
      INSERT INTO record_tombstone (record_id, workspace_id, board_id, object_type_id, parent_id, display_id, deleted_by)
      VALUES (${r.id}, ${ws}, ${r.boardId}, ${r.typeId}, ${r.parentId}, ${r.displayId}, ${actor.principal.id})`);
  }
  // One statement: record_index.parent_id is checked at its end.
  await tx.execute(sql`DELETE FROM record_index WHERE id = ANY(${ids}::uuid[])`);
  // Undo entries that only ever touched these records can't be undone any more.
  await tx.execute(sql`
    DELETE FROM undo_entry u WHERE u.workspace_id = ${ws}
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(u.events) x WHERE (x->>'r')::uuid <> ALL(${ids}::uuid[]))`);

  const board = scope.boards.get(root.boardId);
  await recordSecurityEvent(tx, {
    kind: "record.deleted", actor, subjectRef: root.id,
    detail: { board: board?.key ?? null, record: root.displayId, subItems: all.length - 1 },
  });
  const keys = [
    ...files.map((f) => f.storage_key),
    ...files.flatMap((f) => Object.keys(THUMB_EDGE).map((s) => `thumbs/${f.id}/${s}.webp`)),
    ...docs.flatMap((d) => (d.storage_key ? [d.storage_key] : [])),
  ];
  if (keys.length) await tx.execute(sql`
    INSERT INTO object_cleanup (storage_key)
    SELECT jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb) ON CONFLICT DO NOTHING`);
  return { deleted: all.map((r) => ({ id: r.id, displayId: r.displayId })) };
}
