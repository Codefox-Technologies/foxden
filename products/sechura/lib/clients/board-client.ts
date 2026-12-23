import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import type { OpOf } from "@/lib/changesets/ops";
import { ident } from "@/lib/core/ddl/manager";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import { giveRecordClient } from "@/lib/core/records/commands";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { boardOpenToSql } from "@/lib/portal/board-scope";
import { refreshPortalConfig } from "@/lib/portal/config";
import { emitProjection } from "@/lib/portal/projection";
import { liveClientAccount } from "./accounts";
import { lockClientAccounts, sameAccountViolations } from "./same-account";

/** Without a portal board, an account's contacts sign in to an empty page. */
export async function hasPortalBoard(tx: Tx, workspaceId: Id, accountId: Id): Promise<boolean> {
  return !!(await one(tx, sql`SELECT 1 FROM board_portal bp JOIN board b ON b.id = bp.board_id
    WHERE bp.workspace_id = ${workspaceId} AND bp.enabled AND b.archived_at IS NULL AND ${boardOpenToSql("b", accountId)} LIMIT 1`));
}

/**
 * The one client account a board is for. In the portal the board exists for that account alone: records of
 * another account still on it are shown to nobody, and keep their account. New records take the client and
 * start hidden from it.
 * Setting a client shows no client anything. Taking one off or changing it could, so records other
 * accounts hold there are hidden first, unless `keepShown` puts an earlier state back.
 */
export interface BoardClientReport {
  /** As the person making the change can see them. */
  unassigned: number;
  /** Live records of the board that belong to another client. */
  others: number;
  /** How many of the unassigned ones take the new client (hidden from it). */
  given: number;
  /** Records of the client the board opens to that were there before it: hidden until someone shows them. */
  hidden: number;
}

/**
 * Each is a record change of its own, about 20 ms, while the workspace's configuration is locked. The rest
 * are reported, and the same change again takes the next ones.
 */
export const GIVE_LIMIT = 500;

const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

/**
 * Called only by lib/changesets/execute.ts, with the configuration locked. Only records `who` can read and
 * edit are given a client. A preview writes no record.
 */
export async function applySetBoardClient(tx: Tx, ws: Id, boardId: Id, op: OpOf<"set_board_client">, who: Actor, preview: boolean): Promise<BoardClientReport> {
  await lockClientAccounts(tx, ws, "exclusive");
  const cur = (await one<{ client: Id | null; reference: boolean; requests: boolean; type_id: Id }>(tx, sql`
    SELECT b.client_account_id AS client, b.is_reference AS reference, b.object_type_id AS type_id,
           COALESCE(bp.enabled AND bp.request_view_id IS NOT NULL AND 'request' = ANY(bp.client_actions), false) AS requests
    FROM board b LEFT JOIN board_portal bp ON bp.board_id = b.id WHERE b.id = ${boardId} FOR UPDATE OF b`))!;
  const next = op.client === null ? null : (await liveClientAccount(tx, ws, op.client)).id;
  if (next && cur.reference) throw invalid("A reference board is shared by every client, so it can't belong to one.", { reason: "reference_board" });
  if (!next && op.giveUnassigned) throw invalid("Choose a client to give this board's records to.");
  const defs = await loadTypeDefs(tx, cur.type_id);
  const T = ident(defs.tableName);
  let hidden = 0;
  if (next !== cur.client) {
    // Every client is shown a board that takes requests and has no client.
    if (!next && cur.requests && !op.openToAll)
      throw invalid("This board takes client requests, so without a client every client would see its name and could ask for things on it. Turn off its requests first, or say it should be open to all clients.", { reason: "opens_to_all" });
    if (cur.client && !op.keepShown)
      hidden = (await rows(tx, sql`
        UPDATE record_index ri SET client_hidden = true FROM ${T} r
        WHERE r.id = ri.id AND r.board_id = ${boardId} AND NOT ri.client_hidden
          AND ${next ? sql`r.client_account_id = ${next}` : sql`r.client_account_id <> ${cur.client}`} RETURNING ri.id`)).length;
    await tx.execute(sql`UPDATE board SET client_account_id = ${next} WHERE id = ${boardId}`);
    await emitProjection(tx, { kind: "board", workspaceId: ws, boardId, cause: "config" });
    await refreshPortalConfig(tx, ws, [boardId]);
  }

  const scope = await loadAccessScope(tx, who);
  const live = (which: SQL) => sql`SELECT r.id FROM ${T} r WHERE r.board_id = ${boardId} AND r.archived_at IS NULL AND ${which} AND ${recordReadPredicate(scope, defs, "r")} ORDER BY r.id`;
  const unassigned = (await rows<{ id: Id }>(tx, live(sql`r.client_account_id IS NULL`))).map((r) => r.id);
  const others = (await rows(tx, live(sql`r.client_account_id IS NOT NULL AND r.client_account_id IS DISTINCT FROM ${next}::uuid`))).length;
  let given = 0;
  if (op.giveUnassigned && unassigned.length) {
    const take = unassigned.slice(0, GIVE_LIMIT);
    await assertLinksHold(tx, defs, boardId, take, next!);
    given = take.length;
    if (!preview) for (const recordId of take) await giveRecordClient({ tx, actor: who }, { recordId, boardId, accountId: next! });
  }
  return { unassigned: unassigned.length, others, given, hidden };
}

async function assertLinksHold(tx: Tx, defs: ObjectTypeDef, boardId: Id, ids: Id[], account: Id): Promise<void> {
  const together = new Set(ids);
  let broken = 0;
  for (const id of ids) broken += (await sameAccountViolations(tx, defs, id, { account, boardId })).filter((v) => !together.has(v.other)).length;
  if (broken) throw invalid(`${broken} link${broken === 1 ? "" : "s"} from these records join${broken === 1 ? "s" : ""} them to a record of no client or another one, and that link holds records of one client only. Remove ${broken === 1 ? "it" : "them"} first, or set the client without giving it these records.`,
    { reason: "same_account", links: broken });
}

export function boardClientText(r: BoardClientReport): string[] {
  const n = (x: number, one: string, many: string) => `${x} ${x === 1 ? one : many}`;
  return [
    ...(r.given ? [`${n(r.given, "record takes", "records take")} this client, hidden from it until someone shows ${r.given === 1 ? "it" : "them"}.`] : []),
    ...(r.unassigned > r.given ? [`${n(r.unassigned - r.given, "record has", "records have")} no client and ${r.unassigned - r.given === 1 ? "stays" : "stay"} as ${r.unassigned - r.given === 1 ? "it is" : "they are"}.`] : []),
    ...(r.others ? [`${n(r.others, "record belongs", "records belong")} to another client and ${r.others === 1 ? "keeps" : "keep"} it.`] : []),
    ...(r.hidden ? [`${n(r.hidden, "record that was", "records that were")} already here for a client who can now see this board ${r.hidden === 1 ? "is" : "are"} hidden until someone shows ${r.hidden === 1 ? "it" : "them"}.`] : []),
  ];
}
