import { sql } from "drizzle-orm";
import { ident } from "@/lib/core/ddl/manager";
import { DomainError } from "@/lib/core/errors";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";

/**
 * A `sameAccount` link joins only records of the same client account (two with none count as the same), or
 * one whose target sits on a reference board. Each new edge is checked, and a change of an endpoint's
 * account or board, or of a reference flag, re-validates every edge it touches.
 */
export interface EdgeEnd { account: Id | null; reference: boolean }

export const edgeAllowed = (from: { account: Id | null }, to: EdgeEnd): boolean =>
  to.reference || (from.account ?? null) === (to.account ?? null);

/**
 * Archived or not: an archived field keeps its edges and gets them back when restored, so they are
 * re-validated too.
 */
export const isSameAccountField = (f: FieldDef): boolean =>
  f.type === "link" && !!f.options.sameAccount && !f.options.inverseOf;

/**
 * Every check here reads two rows and the edge between them, which no row lock covers. A writer that
 * relies on the rule holds this lock SHARED (adding an edge, creating a record with an account, a board
 * move); one that changes what the rule reads holds it EXCLUSIVE (an account change, a reference flag, a
 * move in or out of a reference board).
 * Taken before any record row lock, and everything checked under it is read after it is taken.
 */
const accountLockKey = (workspaceId: Id) => `work_account:${workspaceId}`;
export async function lockClientAccounts(tx: Tx, workspaceId: Id, mode: "shared" | "exclusive"): Promise<void> {
  await tx.execute(mode === "shared"
    ? sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${accountLockKey(workspaceId)}, 0))`
    : sql`SELECT pg_advisory_xact_lock(hashtextextended(${accountLockKey(workspaceId)}, 0))`);
}

/** As committed now, never an AccessScope's copy, which may predate the lock. */
export async function boardIsReference(tx: Tx, boardId: Id): Promise<boolean> {
  return !!(await one<{ r: boolean }>(tx, sql`SELECT is_reference AS r FROM board WHERE id = ${boardId}`))?.r;
}

/** As committed now, for the same reason; null: none. */
export async function boardClientOf(tx: Tx, boardId: Id): Promise<Id | null> {
  return (await one<{ c: Id | null }>(tx, sql`SELECT client_account_id AS c FROM board WHERE id = ${boardId}`))?.c ?? null;
}

export interface EdgeViolation {
  fieldId: Id;
  fieldKey: string;
  /** The record at the other end of the edge. */
  other: Id;
  /** The record is the forward end, so its own command may remove the edge. */
  outgoing: boolean;
}

const tableOf = async (tx: Tx, typeId: Id) =>
  (await one<{ t: string }>(tx, sql`SELECT table_name AS t FROM object_type WHERE id = ${typeId}`))?.t;

/** The caller holds the client-account lock exclusively. */
export async function sameAccountViolations(
  tx: Tx, defs: ObjectTypeDef, recordId: Id, next: { account: Id | null; boardId: Id },
): Promise<EdgeViolation[]> {
  const out: EdgeViolation[] = [];
  for (const f of defs.fields.filter(isSameAccountField)) {
    const table = await tableOf(tx, f.options.targetObjectTypeId!);
    if (!table) continue;
    const targets = await rows<{ id: Id; account: Id | null; reference: boolean }>(tx, sql`
      SELECT t.id, t.client_account_id AS account, b.is_reference AS reference
      FROM record_link l JOIN ${ident(table)} t ON t.id = l.to_record JOIN board b ON b.id = t.board_id
      WHERE l.field_id = ${f.id} AND l.from_record = ${recordId} ORDER BY l.position, t.id`);
    for (const t of targets)
      if (!edgeAllowed({ account: next.account }, { account: t.account, reference: t.reference }))
        out.push({ fieldId: f.id, fieldKey: f.key, other: t.id, outgoing: true });
  }
  const incoming = await rows<{ id: Id; key: string; table_name: string }>(tx, sql`
    SELECT f.id, f.key, ot.table_name FROM field f JOIN object_type ot ON ot.id = f.object_type_id
    WHERE f.workspace_id = ${defs.workspaceId} AND f.type = 'link' AND f.dropped_at IS NULL
      AND f.options->>'targetObjectTypeId' = ${defs.id} AND f.options->>'sameAccount' = 'true' AND NOT (f.options ? 'inverseOf')
    ORDER BY f.id`);
  const nextReference = incoming.length ? await boardIsReference(tx, next.boardId) : false;
  for (const g of incoming) {
    const sources = await rows<{ id: Id; account: Id | null }>(tx, sql`
      SELECT x.id, x.client_account_id AS account FROM record_link l JOIN ${ident(g.table_name)} x ON x.id = l.from_record
      WHERE l.field_id = ${g.id} AND l.to_record = ${recordId} ORDER BY x.id`);
    for (const s of sources)
      if (!edgeAllowed({ account: s.account }, { account: next.account, reference: nextReference }))
        out.push({ fieldId: g.id, fieldKey: g.key, other: s.id, outgoing: false });
  }
  return out;
}

/** The refusal names only the field. */
export function assertSameAccountEdge(field: FieldDef, from: EdgeEnd, to: EdgeEnd): void {
  if (!field.options.sameAccount || edgeAllowed(from, to)) return;
  throw new DomainError("link_target_invalid", `${field.name} links only to records of the same client account.`, { field: field.key, reason: "same_account" });
}

/**
 * Admins approve it, machines never. On: every record on the board must have no account. Off: no
 * same-account edge may lose the exemption it relies on. Answers whether the flag changed.
 */
export async function applySetBoardReference(tx: Tx, board: { id: Id; objectTypeId: Id; workspaceId: Id }, reference: boolean): Promise<boolean> {
  await lockClientAccounts(tx, board.workspaceId, "exclusive");
  const cur = await one<{ is_reference: boolean; client: Id | null; table_name: string }>(tx, sql`
    SELECT b.is_reference, b.client_account_id AS client, ot.table_name FROM board b JOIN object_type ot ON ot.id = b.object_type_id WHERE b.id = ${board.id} FOR UPDATE OF b`);
  if (!cur || cur.is_reference === reference) return false;
  const T = ident(cur.table_name);
  if (reference) {
    if (cur.client) throw new DomainError("validation", "This board belongs to a client: a reference board is shared by every client. Take its client off first.", { reason: "board_client" });
    const n = await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM ${T} WHERE board_id = ${board.id} AND client_account_id IS NOT NULL`);
    if (n?.n) throw new DomainError("validation", `${n.n} record${n.n === 1 ? "" : "s"} on this board belong${n.n === 1 ? "s" : ""} to a client account. A reference board's records have none: clear them first.`,
      { reason: "accounts_on_board", records: n.n });
  } else {
    const fields = await rows<{ id: Id; table_name: string }>(tx, sql`
      SELECT f.id, ot.table_name FROM field f JOIN object_type ot ON ot.id = f.object_type_id
      WHERE f.type = 'link' AND f.dropped_at IS NULL AND f.options->>'targetObjectTypeId' = ${board.objectTypeId}
        AND f.options->>'sameAccount' = 'true' AND NOT (f.options ? 'inverseOf')`);
    let n = 0;
    for (const f of fields) {
      const r = await one<{ n: number }>(tx, sql`
        SELECT count(*)::int AS n FROM record_link l
        JOIN ${ident(f.table_name)} x ON x.id = l.from_record AND x.client_account_id IS NOT NULL
        JOIN ${T} t ON t.id = l.to_record AND t.board_id = ${board.id}
        WHERE l.field_id = ${f.id}`);
      n += r?.n ?? 0;
    }
    if (n) throw new DomainError("validation", `${n} same-account link${n === 1 ? "" : "s"} from a client's record point${n === 1 ? "s" : ""} at this board's records, which they may only do while it is a reference board. Remove them first.`,
      { reason: "same_account", links: n });
  }
  await tx.execute(sql`UPDATE board SET is_reference = ${reference} WHERE id = ${board.id}`);
  return true;
}
