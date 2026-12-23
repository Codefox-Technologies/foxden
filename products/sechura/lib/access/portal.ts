import { sql, type SQL } from "drizzle-orm";
import { boardRowFrom } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import type { BoardRow, Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import type { Actor, PortalCommandGrant } from "./actor";
import type { AccessScope, BoardGrant } from "./boards";
import type { RecordAccessView, WriteAction } from "./decision";
import { NO_RULES } from "./rules/load";

/**
 * A client's one write. Clients never reach the staff access path; this module is what the access decision
 * reads for a client carrying a `PortalCommandGrant` on the `portal` channel, and for nobody else:
 * - read: exactly the granted record, while it stays in the granted account and board and isn't archived
 * (re-read under its row lock, so a concurrent move away is caught); never a mention, link target or
 * parent;
 * - write: exactly the granted action. `update` changes only the granted fields; `create` makes one record
 * with the session's account, never a body's;
 * - no rules, participant grant or approvals.
 * The SQL form (`portalReadPredicate`) must say the same as the yes/no form.
 */

export function portalGrantOf(actor: Actor): PortalCommandGrant | null {
  return actor.principal.kind === "client" && actor.channel === "portal" && actor.portal ? actor.portal : null;
}

export async function loadPortalCommandScope(tx: Tx, actor: Actor): Promise<AccessScope> {
  const grant = portalGrantOf(actor);
  const boards = new Map<Id, BoardRow>();
  const grants = new Map<Id, BoardGrant>();
  if (grant) {
    // The granted board only, for `boardFor`. Every record decision still goes through `portalCovers`.
    for (const r of await rows<Record<string, unknown>>(tx, sql`
      SELECT * FROM board WHERE id = ${grant.boardId} AND workspace_id = ${actor.principal.workspaceId}`)) {
      const b = boardRowFrom(r);
      boards.set(b.id, b);
      grants.set(b.id, { read: true, preset: null, via: "portal" });
    }
  }
  return { actor, boards, grants, approvalRecords: new Map(), rules: NO_RULES, ...(grant ? { portal: grant } : {}) };
}

export function portalCovers(scope: AccessScope, rec: RecordAccessView): boolean {
  const g = scope.portal && portalGrantOf(scope.actor);
  return !!g && g.recordId !== null && rec.id === g.recordId && rec.boardId === g.boardId
    && rec.clientAccountId === g.accountId && !rec.archivedAt;
}

/** The SQL form of `portalCovers` over `<alias>` (a row of a type table). */
export function portalReadPredicate(scope: AccessScope, alias: string): SQL {
  const g = scope.portal && portalGrantOf(scope.actor);
  if (!g || g.recordId === null) return sql`false`;
  const a = sql.identifier(alias);
  return sql`(${a}.id = ${g.recordId}::uuid AND ${a}.board_id = ${g.boardId}::uuid AND ${a}.client_account_id = ${g.accountId}::uuid AND ${a}.archived_at IS NULL)`;
}

/** `not_found` when the record isn't the client's to read, `forbidden` otherwise. */
export function assertPortalWrite(scope: AccessScope, action: WriteAction, before: RecordAccessView | null, after: RecordAccessView, afterAction: WriteAction): void {
  const g = scope.portal && portalGrantOf(scope.actor);
  if (before && !portalCovers(scope, before)) throw notFound();
  const refuse = () => new DomainError("forbidden", "You can't make that change here.");
  if (!g || action !== g.write || afterAction !== action) throw refuse();
  if (action === "create") {
    if (before || g.recordId !== null || after.boardId !== g.boardId || after.clientAccountId !== g.accountId || after.archivedAt) throw refuse();
    return;
  }
  if (!before || !portalCovers(scope, after)) throw refuse();
  if (action === "update") {
    const allowed = new Set(g.fieldKeys ?? []);
    const keysOf = (v: RecordAccessView) => Object.keys(v.values ?? {});
    // The view's values are keyed by field key, as the grant names them. Titles never change here.
    if (before.title !== after.title) throw refuse();
    for (const k of new Set([...keysOf(before), ...keysOf(after)])) {
      const same = JSON.stringify(before.values?.[k] ?? null) === JSON.stringify(after.values?.[k] ?? null);
      if (!same && !allowed.has(k)) throw refuse();
    }
  }
}
