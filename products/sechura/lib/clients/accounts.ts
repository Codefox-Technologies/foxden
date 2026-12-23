import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { capabilitiesOf } from "@/lib/access/capabilities";
import type { OpOf } from "@/lib/changesets/ops";
import { DomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";

/**
 * Archived, never deleted. Changed only through the four change-set operations, which no machine channel
 * may propose or apply. Archiving shuts its contacts out of the portal at once; restoring lets them sign
 * in again (their old sessions stay gone).
 */
export interface ClientAccount { id: Id; key: string; name: string; archivedAt: Date | null; createdAt: Date }
export interface ClientAccountSummary extends ClientAccount { contacts: number; activeContacts: number }

const invalid = (m: string, details?: Record<string, unknown>) => new DomainError("validation", m, details);

/** Read before a field of the same key, like the other attribute columns. */
export const CLIENT_ACCOUNT = "client_account";

/** Stored or proposed, not yet validated. Looks inside branches, for_each bodies and timeouts too. */
export function definitionWritesClientAccount(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(definitionWritesClientAccount);
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if ((o.kind === "set_field" || o.kind === "clear_field") && o.field === CLIENT_ACCOUNT) return true;
  return Object.values(o).some(definitionWritesClientAccount);
}

/**
 * Members and agents that read records, and the workspace's own automations. Guests are outsiders on named
 * boards; clients and public readers never reach a staff read.
 */
export function mayListClientAccounts(actor: Actor): boolean {
  const k = actor.principal.kind;
  return (k === "member" || k === "agent" || k === "automation") && capabilitiesOf(actor).has("records.read");
}

const fromRow = (r: Record<string, unknown>): ClientAccount => ({
  id: r.id as Id, key: r.key as string, name: r.name as string, archivedAt: toDate(r.archived_at), createdAt: toDate(r.created_at)!,
});

export async function listClientAccounts(tx: Tx, actor: Actor, opts: { includeArchived?: boolean } = {}): Promise<ClientAccountSummary[]> {
  if (!mayListClientAccounts(actor)) throw new DomainError("forbidden", "You can't see client accounts.");
  const r = await rows<Record<string, unknown>>(tx, sql`
    SELECT a.id, a.key, a.name, a.archived_at, a.created_at,
           count(p.id)::int AS contacts, count(p.id) FILTER (WHERE p.deactivated_at IS NULL)::int AS active_contacts
    FROM client_account a LEFT JOIN principal p ON p.client_account_id = a.id
    WHERE a.workspace_id = ${actor.principal.workspaceId} ${opts.includeArchived ? sql`` : sql`AND a.archived_at IS NULL`}
    GROUP BY a.id ORDER BY lower(a.name), a.key`);
  return r.map((x) => ({ ...fromRow(x), contacts: x.contacts as number, activeContacts: x.active_contacts as number }));
}

export async function findClientAccount(tx: Tx, workspaceId: Id, ref: string): Promise<ClientAccount | undefined> {
  const r = await one<Record<string, unknown>>(tx, isUuid(ref)
    ? sql`SELECT * FROM client_account WHERE workspace_id = ${workspaceId} AND id = ${ref}`
    : sql`SELECT * FROM client_account WHERE workspace_id = ${workspaceId} AND key = ${ref}`);
  return r && fromRow(r);
}

/** By key or id; an unknown or archived one is refused. */
export async function liveClientAccount(tx: Tx, workspaceId: Id, ref: string): Promise<ClientAccount> {
  const a = await findClientAccount(tx, workspaceId, ref);
  if (!a) throw invalid(`There's no client account "${ref}".`, { field: "client_account" });
  if (a.archivedAt) throw invalid(`The client account ${a.name} is archived.`, { field: "client_account" });
  return a;
}

export async function clientAccountKeys(tx: Tx, ids: Id[]): Promise<Map<Id, { key: string; name: string }>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const r = await rows<{ id: Id; key: string; name: string }>(tx, sql`
    SELECT id, key, name FROM client_account WHERE id IN (${sql.join(unique.map((i) => sql`${i}::uuid`), sql`, `)})`);
  return new Map(r.map((x) => [x.id, { key: x.key, name: x.name }]));
}

type AccountOp = OpOf<"create_client_account" | "update_client_account" | "archive_client_account" | "restore_client_account">;

export async function applyClientAccountOp(tx: Tx, workspaceId: Id, op: AccountOp): Promise<void> {
  if (op.op === "create_client_account") {
    if (await findClientAccount(tx, workspaceId, op.key)) throw invalid(`There's already a client account "${op.key}".`, { code: "duplicate_key" });
    await tx.execute(sql`INSERT INTO client_account (id, workspace_id, key, name) VALUES (${newId()}, ${workspaceId}, ${op.key}, ${op.name.trim()})`);
    return;
  }
  const a = await findClientAccount(tx, workspaceId, op.key);
  if (!a) throw invalid(`There's no client account "${op.key}".`, { code: "unknown_reference" });
  switch (op.op) {
    case "update_client_account":
      if (op.set.name !== undefined) await tx.execute(sql`UPDATE client_account SET name = ${op.set.name.trim()} WHERE id = ${a.id}`);
      return;
    case "archive_client_account":
      if (a.archivedAt) throw invalid(`The client account ${a.name} is already archived.`);
      await tx.execute(sql`UPDATE client_account SET archived_at = now() WHERE id = ${a.id}`);
      // Its contacts are shut out at once.
      await tx.execute(sql`DELETE FROM portal_session WHERE client_account_id = ${a.id}`);
      return;
    case "restore_client_account":
      if (!a.archivedAt) throw invalid(`The client account ${a.name} isn't archived.`);
      await tx.execute(sql`UPDATE client_account SET archived_at = NULL WHERE id = ${a.id}`);
      return;
  }
}
