import { sql } from "drizzle-orm";
import { actorFromPrincipal, principalRowFrom, type Actor, type PortalCommandGrant } from "@/lib/access/actor";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { ClientAction, ClientActionGrant, PortalActor } from "../contract";
import { portalOpen } from "../auth/settings";
import { boardOpenTo, boardOpenToSql } from "../board-scope";
import { lockClientAccounts } from "@/lib/clients/same-account";
import { portalDecision } from "../projection";

/**
 * The one gate before a client's write, in the write's own transaction. It trusts nothing a request said:
 * the account is the portal session's, re-read here.
 * 1. An active client principal of the actor's workspace and account, the account live, the portal on.
 * 2. The record: in the account's LIVE portal generation AND exposed by the live decision
 * (portalDecision). Anything else is `not_found`, the same answer every time.
 * 3. The board's client actions: otherwise `forbidden`, decided only after the record was found, so it
 * says nothing about records the client can't see.
 * The command that follows gets a grant for exactly this write, and `stillExposed` re-checks the record
 * under its row lock.
 */

export const NOT_FOUND = () => notFound();
const forbidden = (m: string) => new DomainError("forbidden", m);

interface ClientRow extends Record<string, unknown> { account_archived: unknown }

/** Re-read from the database, or `not_found`. */
async function clientOf(tx: Tx, actor: PortalActor): Promise<Record<string, unknown>> {
  if (actor?.kind !== "portal" || !isUuid(actor.principalId ?? "") || !isUuid(actor.clientAccountId ?? "") || !isUuid(actor.workspaceId ?? ""))
    throw NOT_FOUND();
  const p = await one<ClientRow>(tx, sql`
    SELECT p.*, a.archived_at AS account_archived FROM principal p JOIN client_account a ON a.id = p.client_account_id
    WHERE p.id = ${actor.principalId}`);
  if (!p || p.kind !== "client" || p.deactivated_at || p.account_archived || p.workspace_id !== actor.workspaceId
    || p.client_account_id !== actor.clientAccountId) throw NOT_FOUND();
  if (!(await portalOpen(tx, actor.workspaceId))) throw NOT_FOUND();
  return p;
}

/**
 * In the board's live generation, and exposed to the account by the live decision. Its board, or
 * `not_found`.
 */
export async function liveAccountRecord(tx: Tx, actor: PortalActor, recordId: Id): Promise<Id> {
  if (!isUuid(recordId)) throw NOT_FOUND();
  const live = await one<{ board_id: Id }>(tx, sql`
    SELECT pr.board_id FROM portal_record pr JOIN portal_generation g ON g.board_id = pr.board_id AND g.live = pr.generation
    WHERE pr.record_id = ${recordId} AND pr.client_account_id = ${actor.clientAccountId} AND NOT pr.reference`);
  if (!live) throw NOT_FOUND();
  const now = await portalDecision(tx, recordId);
  if (!now || now.reference || now.accountId !== actor.clientAccountId || now.boardId !== live.board_id) throw NOT_FOUND();
  return live.board_id;
}

async function boardActions(tx: Tx, boardId: Id): Promise<{ enabled: boolean; reference: boolean; client: Id | null; actions: string[]; requestView: Id | null } | null> {
  return (await one<{ enabled: boolean; reference: boolean; client: Id | null; actions: string[]; requestView: Id | null }>(tx, sql`
    SELECT bp.enabled, b.is_reference AS reference, b.client_account_id AS client, bp.client_actions AS actions, bp.request_view_id AS "requestView"
    FROM board_portal bp JOIN board b ON b.id = bp.board_id WHERE bp.board_id = ${boardId} AND b.archived_at IS NULL`)) ?? null;
}

/** Approve votes through decideAsClient instead. */
function writeOf(action: ClientAction, fieldKeys?: string[]): PortalCommandGrant["write"] | null {
  switch (action) {
    case "comment": return "comment";
    case "upload": return fieldKeys?.length ? "update" : "comment"; // Into an exposed file field, or onto the client's own comment
    case "request": return "create";
    case "approve": return null;
    case "follow": return null; // A subscription, not a record write
  }
}

/** `target` is a record, or `{ board }` for a request. */
export async function authorizeClientAction(
  tx: Tx, actor: PortalActor, action: ClientAction, target: Id | { board: Id }, opts: { fieldKeys?: string[] } = {},
): Promise<ClientActionGrant> {
  const p = await clientOf(tx, actor);
  let boardId: Id;
  let recordId: Id | null = null;
  if (typeof target === "string") {
    if (action === "request") throw NOT_FOUND();
    boardId = await liveAccountRecord(tx, actor, target);
    recordId = target;
  } else {
    if (action !== "request" || !isUuid(target?.board ?? "")) throw NOT_FOUND();
    boardId = target.board;
    // A board changing client holds this lock exclusively until it commits: wait, then read whose it is now.
    await lockClientAccounts(tx, actor.workspaceId, "shared");
    // The board must be one of the account's pages: it takes requests through a bound form, or holds the
    // account's records in its live generation. Any other is refused exactly as a random id is, so `forbidden`
    // below speaks only of a board the client can already see.
    const shown = await one(tx, sql`
      SELECT 1 FROM portal_board pb
      WHERE pb.board_id = ${boardId} AND pb.workspace_id = ${actor.workspaceId} AND NOT pb.reference AND ${boardOpenToSql("pb", actor.clientAccountId)}
        AND (('request' = ANY(pb.client_actions) AND pb.request_form IS NOT NULL)
          OR EXISTS (SELECT 1 FROM portal_record pr JOIN portal_generation g ON g.board_id = pr.board_id AND g.live = pr.generation
                     WHERE pr.board_id = pb.board_id AND pr.client_account_id = ${actor.clientAccountId} AND NOT pr.reference))`);
    if (!shown) throw NOT_FOUND();
  }
  const b = await boardActions(tx, boardId);
  if (!b || !b.enabled || b.reference || !boardOpenTo(b.client, actor.clientAccountId)) throw NOT_FOUND();
  if (!b.actions.includes(action)) throw forbidden("That isn't available on this board.");
  if (action === "request" && !b.requestView) throw forbidden("That isn't available on this board.");
  const write = writeOf(action, opts.fieldKeys);
  const grant: PortalCommandGrant | undefined = write
    ? { accountId: actor.clientAccountId, boardId, recordId, write, ...(write === "update" ? { fieldKeys: [...opts.fieldKeys!] } : {}) }
    : undefined;
  const commandActor: Actor = { ...actorFromPrincipal(principalRowFrom(p), [], { channel: "portal" }), ...(grant ? { portal: grant } : {}) };
  return { actor: commandActor, recordId, boardId };
}

/** For what touches only their own state (reading their notices). */
export async function authorizeClient(tx: Tx, actor: PortalActor): Promise<void> {
  await clientOf(tx, actor);
}

/**
 * Sight of a record without a board action (unfollowing one, reading its notices). Its board, or
 * `not_found`.
 */
export async function authorizeSight(tx: Tx, actor: PortalActor, recordId: Id): Promise<Id> {
  await clientOf(tx, actor);
  return liveAccountRecord(tx, actor, recordId);
}

/** Under the record's row lock. Otherwise the write rolls back as `not_found`. */
export async function stillExposed(tx: Tx, actor: PortalActor, recordId: Id, boardId: Id): Promise<void> {
  const now = await portalDecision(tx, recordId);
  if (!now || now.reference || now.accountId !== actor.clientAccountId || now.boardId !== boardId) throw NOT_FOUND();
}
