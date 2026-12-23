import { sql } from "drizzle-orm";
import { deniedByFeed } from "@/lib/access/feed";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";

/** The one rule for every email Sechura sends. */

/** Members and guests, active, with an address. Never an agent, nor somebody Admin suspended. */
export async function peopleAddresses(tx: Tx, workspaceId: Id, ids: Id[]): Promise<Array<{ id: Id; email: string; name: string }>> {
  if (!ids.length) return [];
  const people = await rows<{ id: Id; email: string; name: string }>(tx, sql`
    SELECT id, email, name FROM principal WHERE workspace_id = ${workspaceId} AND deactivated_at IS NULL AND email IS NOT NULL
      AND kind IN ('member', 'guest')
      AND id = ANY(ARRAY[${sql.join(ids.map((x) => sql`${x}`), sql`, `)}]::uuid[])`);
  const denied = await deniedByFeed(people.map((p) => p.id));
  return people.filter((p) => !denied.has(p.id));
}

/** Less any that belong to an agent of this workspace. */
export async function notAgentAddresses(tx: Tx, workspaceId: Id, addresses: string[]): Promise<string[]> {
  if (!addresses.length) return addresses;
  const agents = new Set((await rows<{ email: string }>(tx, sql`
    SELECT email FROM principal WHERE workspace_id = ${workspaceId} AND kind = 'agent' AND email IS NOT NULL
      AND email = ANY(ARRAY[${sql.join(addresses.map((a) => sql`${a.toLowerCase()}`), sql`, `)}]::text[])`)).map((r) => r.email));
  return addresses.filter((a) => !agents.has(a.toLowerCase()));
}
