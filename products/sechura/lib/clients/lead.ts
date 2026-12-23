import { sql } from "drizzle-orm";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, readableBoardByKey } from "@/lib/access/boards";
import { requireCapability, requireUiRecentAuth } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";

/**
 * A board's owner may invite a contact a manager has already added: the link goes to the address on file,
 * so it lets nobody new in. Adding or changing a contact stays a manager's: a contact reads everything
 * shared with the whole account, on boards this lead may not see.
 */

const INVITES = { max: 20, windowMs: 60 * 60_000 };
const isManager = (a: Actor) => a.principal.kind === "member" && a.principal.role === "admin";

/** In the app, recently signed in. The refusal never says whether the contact exists. */
export async function assertMayInvite(tx: Tx, actor: Actor, contactId: Id): Promise<void> {
  requireUiRecentAuth(actor);
  if (isManager(actor)) return;
  requireCapability(actor, "records.write");
  const leads = actor.principal.kind === "member" && await one(tx, sql`
    SELECT 1 FROM principal p JOIN board b ON b.client_account_id = p.client_account_id AND b.workspace_id = p.workspace_id
    WHERE p.id = ${contactId} AND p.kind = 'client' AND p.workspace_id = ${actor.principal.workspaceId}
      AND b.owner_id = ${actor.principal.id} AND b.archived_at IS NULL`);
  if (!leads) throw new DomainError("forbidden", "Only a manager, or the person who leads one of this client's boards, can invite them.");
}

/** A manager's are not counted. */
export function limitInvites(actor: Actor): void {
  if (!isManager(actor) && !rateLimit("sechura.client.invite", actor.principal.id, INVITES))
    throw new DomainError("rate_limited", "That's a lot of invitations at once. Please wait a while and try again.");
}

/** For its owner or a manager: names only, never an address. */
export async function boardClientContacts(tx: Tx, actor: Actor, boardKey: string): Promise<Array<{ id: Id; name: string; active: boolean }>> {
  requireUiRecentAuth(actor);
  const board = readableBoardByKey(await loadAccessScope(tx, actor), boardKey);
  if (!board) throw notFound("board");
  if (!isManager(actor) && board.ownerId !== actor.principal.id) throw new DomainError("forbidden", "Only a manager, or the person who leads this board, can see who is at its client.");
  if (!board.clientAccountId) return [];
  return rows(tx, sql`
    SELECT id, name, deactivated_at IS NULL AS active FROM principal
    WHERE client_account_id = ${board.clientAccountId} AND kind = 'client' ORDER BY lower(name), id`);
}
