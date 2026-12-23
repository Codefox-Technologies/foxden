import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { rows, type Tx } from "@/lib/db/tx";
import type { Id, PrincipalKind } from "@/lib/core/types";

/** Client-safe shape. */
export interface Person { id: Id; name: string; kind: PrincipalKind; me?: boolean }
export interface TeamRef { id: Id; name: string }

/**
 * Active members, guests and agents; never clients or the system principal. Names only: no emails leave
 * the server through this.
 */
export async function peopleDirectory(tx: Tx, actor: Actor): Promise<Person[]> {
  return rows<Person>(tx, sql`
    SELECT id, name, kind, id = ${actor.principal.id} AS me FROM principal
    WHERE workspace_id = ${actor.principal.workspaceId} AND deactivated_at IS NULL
      AND kind IN ('member', 'guest', 'agent')
    ORDER BY lower(name), id`);
}

export async function teamDirectory(tx: Tx, actor: Actor): Promise<TeamRef[]> {
  return rows<TeamRef>(tx, sql`
    SELECT id, name FROM team WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL
    ORDER BY lower(name), id`);
}
