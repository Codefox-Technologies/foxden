import { sql, type SQL } from "drizzle-orm";
import { loadSystemPrincipal, systemActor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { ident } from "@/lib/core/ddl/manager";
import type { Condition } from "@/lib/core/query/ast";
import { compileCondition } from "@/lib/core/query/compile";
import { compileContextFor } from "@/lib/core/query/list";
import type { Id, ObjectTypeDef, RecordRow } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { boardOpenTo } from "@/lib/portal/board-scope";
import { portalOpen } from "@/lib/portal/auth/settings";

/**
 * Whether a client account may approve a record, evaluated live. All must hold: the record is the
 * account's, not hidden from it, and the board no other client's; the portal is on for the workspace and
 * the board; the record satisfies the exposure predicate (NULL exposes nothing); the board lists
 * `approve`.
 * Asked at the request and at every client vote, link view and use, so a change since shuts the client out
 * at once. Fail closed: anything archived, or an exposure that doesn't compile or names `me`, `my_teams`,
 * `today` or `now`, answers "can't see". Must agree with portalDecision (lib/portal/projection.ts).
 */
export type ClientApprovalBlock = "no_client_account" | "client_cannot_see" | "client_approvals_off";

export async function clientApprovalBlock(tx: Tx, defs: ObjectTypeDef, row: RecordRow, accountId: Id | null = row.clientAccountId): Promise<ClientApprovalBlock | null> {
  if (!row.clientAccountId) return "no_client_account";
  if (row.clientAccountId !== accountId || row.archivedAt || row.clientHidden) return "client_cannot_see";
  const b = await one<{ enabled: boolean | null; exposure: Condition | null; client_actions: string[] | null; reference: boolean; archived: boolean; client: Id | null; account_live: boolean }>(tx, sql`
    SELECT bp.enabled, bp.exposure, bp.client_actions, b.is_reference AS reference, b.archived_at IS NOT NULL AS archived,
           b.client_account_id AS client,
           EXISTS (SELECT 1 FROM client_account c WHERE c.id = ${accountId} AND c.workspace_id = ${row.workspaceId} AND c.archived_at IS NULL) AS account_live
    FROM board b LEFT JOIN board_portal bp ON bp.board_id = b.id
    WHERE b.id = ${row.boardId} AND b.workspace_id = ${row.workspaceId}`);
  if (!b || !b.account_live || b.enabled !== true || b.reference || b.archived || !b.exposure || !boardOpenTo(b.client, row.clientAccountId)) return "client_cannot_see";
  if (!(await portalOpen(tx, row.workspaceId))) return "client_cannot_see";
  if (!(await exposureHolds(tx, defs, row, b.exposure))) return "client_cannot_see";
  return (b.client_actions ?? []).includes("approve") ? null : "client_approvals_off";
}

/** Whether the client the record belongs to can open it in the portal now. */
export async function clientSees(tx: Tx, defs: ObjectTypeDef, row: RecordRow): Promise<boolean> {
  const block = await clientApprovalBlock(tx, defs, row);
  return block === null || block === "client_approvals_off";
}

const isBinding = (v: unknown) => !!v && typeof v === "object" && "binding" in (v as object);

/** Reads anything that differs per viewer or per moment. */
function viewerDependent(c: Condition): boolean {
  if ("all" in c) return c.all.some(viewerDependent);
  if ("any" in c) return c.any.some(viewerDependent);
  if ("not" in c) return viewerDependent(c.not);
  if ("right" in c) return Array.isArray(c.right) ? c.right.some(isBinding) : isBinding(c.right);
  return "linked" in c || "event" in c;
}

/** Compiled as System, own fields only. */
async function exposureHolds(tx: Tx, defs: ObjectTypeDef, row: RecordRow, exposure: Condition): Promise<boolean> {
  if (typeof exposure !== "object" || viewerDependent(exposure)) return false;
  const scope = await loadAccessScope(tx, systemActor(await loadSystemPrincipal(tx, row.workspaceId)));
  const cc = { ...(await compileContextFor(tx, scope, defs)), context: "access" as const };
  let where: SQL;
  try { where = compileCondition(cc, exposure, "r"); } catch { return false; }
  return !!(await one(tx, sql`SELECT 1 AS ok FROM ${ident(defs.tableName)} r WHERE r.id = ${row.id} AND ${where}`));
}
