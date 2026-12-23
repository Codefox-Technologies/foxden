import { sql } from "drizzle-orm";
import type { Id } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";

/**
 * Staff (member, guest, agent) are unique by email per workspace; a client by (client account, email), so
 * one address may name a staff member and any number of client contacts. Every lookup says which side it
 * serves in its own WHERE clause and never crosses it.
 */

export interface StaffByEmail { id: Id; name: string; kind: string; role: string | null; deactivatedAt: unknown }

/**
 * Never a client. `forUpdate` locks its row, for a caller that decides on it and writes in the same
 * transaction.
 */
export async function staffPrincipalByEmail(tx: Tx, workspaceId: Id, email: string, opts: { forUpdate?: boolean } = {}): Promise<StaffByEmail | undefined> {
  const r = await one<{ id: Id; name: string; kind: string; role: string | null; deactivated_at: unknown }>(tx, sql`
    SELECT id, name, kind, role, deactivated_at FROM principal
    WHERE workspace_id = ${workspaceId} AND email = ${email.trim().toLowerCase()} AND kind <> 'client'
    ${opts.forUpdate ? sql`FOR UPDATE` : sql``}`);
  return r && { id: r.id, name: r.name, kind: r.kind, role: r.role, deactivatedAt: r.deactivated_at };
}

export interface ClientByEmail {
  id: Id;
  name: string;
  clientAccountId: Id;
  accountName: string;
  active: boolean;
  accountArchived: boolean;
}

/** One per account, by account name. */
export async function clientPrincipalsByEmail(tx: Tx, workspaceId: Id, email: string): Promise<ClientByEmail[]> {
  const r = await rows<{ id: Id; name: string; account_id: Id; account_name: string; active: boolean; archived: boolean }>(tx, sql`
    SELECT p.id, p.name, a.id AS account_id, a.name AS account_name,
           p.deactivated_at IS NULL AS active, a.archived_at IS NOT NULL AS archived
    FROM principal p JOIN client_account a ON a.id = p.client_account_id
    WHERE p.workspace_id = ${workspaceId} AND p.email = ${email.trim().toLowerCase()} AND p.kind = 'client'
    ORDER BY lower(a.name), a.id`);
  return r.map((x) => ({ id: x.id, name: x.name, clientAccountId: x.account_id, accountName: x.account_name, active: x.active, accountArchived: x.archived }));
}

/** "ruth.calder@…" is "Ruth Calder". A name is shown to clients; the address isn't theirs to see. */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0]!.split("+")[0]!;
  return local.split(/[._-]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") || "Someone";
}
