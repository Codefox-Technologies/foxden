import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type Tx } from "@/lib/db/client";
import { newId } from "@/lib/ids";
import { logAccess } from "@/lib/admin/access-log";
import { displayCallerNumber } from "@/lib/calls/display";
import { normaliseDialled, typedNumberIn } from "./number";
import { CUSTOMERS } from "@/lib/place-names";

/**
 * The admission reads this at the dial, at the agent's join and at the fence, so an entry stops the very next call
 * wherever it is in flight. Entries are never deleted and never rewritten: removal is recorded once. Fennec removes
 * only an entry that came from Fennec.
 */
export interface SuppressionEntry {
  id: string; number: string; e164: string; scope: "tenant" | "client" | "campaign"; source: string; reason: string | null;
  addedBy: string | null; addedAt: string; interactionId: string | null; removedAt: string | null; removedBy: string | null;
  /** Fennec took this entry and holds it on its own side (`lib/fennec/refusals.ts`): removing it here does not allow the number there. */
  inFennec: boolean;
}

/**
 * A number typed without a country code is read in the tenant's home country; `suppressionPost` is South Africa's
 * reading, the shape the MCP tools describe.
 */
export const suppressionPostIn = (home: string) => z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), number: typedNumberIn(home), reason: z.string().trim().max(200).optional() }).strict(),
  z.object({ action: z.literal("remove"), id: z.string().regex(/^sup_[A-Za-z0-9]{16}$/), reason: z.string().trim().max(200).optional() }).strict(),
]);
export const suppressionPost = suppressionPostIn("ZA");

export async function listSuppression(tenantId: string, opts: { removed?: boolean } = {}): Promise<SuppressionEntry[]> {
  const rows = await db.execute<{ id: string; e164: string; scope: SuppressionEntry["scope"]; source: string; reason: string | null; added_by: string | null;
    effective_at: Date; interaction_id: string | null; removed_at: Date | null; removed_by: string | null; in_fennec: boolean }>(sql`
    SELECT s.id, s.e164, s.scope, s.source, s.reason, COALESCE(NULLIF(a.name, ''), a.email) AS added_by, s.effective_at, s.interaction_id,
      s.removed_at, COALESCE(NULLIF(r.name, ''), r.email, CASE s.removed_app WHEN 'fennec' THEN ${CUSTOMERS}::text END) AS removed_by,
      EXISTS (SELECT 1 FROM fennec_refusals t WHERE t.entry_id = s.id AND t.told_at IS NOT NULL) AS in_fennec
    FROM suppression_entries s LEFT JOIN users a ON a.id = s.added_by LEFT JOIN users r ON r.id = s.removed_by
    WHERE s.tenant_id = ${tenantId} AND ${opts.removed ? sql`TRUE` : sql`s.removed_at IS NULL`}
    ORDER BY (s.removed_at IS NULL) DESC, COALESCE(s.removed_at, s.effective_at) DESC, s.version DESC LIMIT 1000`);
  return rows.map(r => ({ id: r.id, number: displayCallerNumber(r.e164), e164: r.e164, scope: r.scope, source: r.source, reason: r.reason, addedBy: r.added_by,
    addedAt: new Date(r.effective_at).toISOString(), interactionId: r.interaction_id,
    removedAt: r.removed_at ? new Date(r.removed_at).toISOString() : null, removedBy: r.removed_by, inFennec: r.in_fennec }));
}

/**
 * Cape's own entry in force for this number that covers a call of `clientId` (the tenant's, or the client's). One
 * that came from Fennec does not count: Fennec can end it, and a refusal made here must outlive that.
 */
async function inForce(tx: Tx, tenantId: string, clientId: string | null, e164: string): Promise<string | null> {
  const [row] = await tx.execute<{ id: string }>(sql`SELECT id FROM suppression_entries WHERE tenant_id = ${tenantId} AND e164 = ${e164}
    AND source <> 'fennec' AND removed_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())
    AND (scope = 'tenant' OR (scope = 'client' AND scope_id = ${clientId})) ORDER BY version LIMIT 1`);
  return row?.id ?? null;
}

export type AddResult = { status: "ok"; entry: SuppressionEntry } | { status: "exists"; id: string } | { status: "invalid_number" };

export async function addSuppression(actor: { userId: string; req: Request }, tenantId: string, input: { number: string; reason?: string }): Promise<AddResult> {
  const n = normaliseDialled(input.number);
  if (!n.ok) return { status: "invalid_number" };
  return db.transaction(async tx => {
    // One writer per number at a time, so two admins adding it at once make one entry.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`suppression:${tenantId}:${n.e164}`}))`);
    const existing = await inForce(tx, tenantId, null, n.e164);
    if (existing) return { status: "exists", id: existing } as const;
    const id = newId("sup");
    const reason = input.reason?.trim() || null;
    await tx.execute(sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source, reason, added_by)
      VALUES (${id}, ${tenantId}, 'tenant', ${tenantId}, ${n.e164}, 'tenant-block', ${reason}, ${actor.userId})`);
    await logAccess(tx, { userId: actor.userId, action: "admin.suppression.add", subject: `suppression:${id}`, req: actor.req, detail: { e164: n.e164, reason } });
    const [entry] = await entriesById(tx, [id]);
    return { status: "ok", entry } as const;
  });
}

export async function removeSuppression(actor: { userId: string; req: Request }, tenantId: string, id: string, reason?: string): Promise<SuppressionEntry | null> {
  return db.transaction(async tx => {
    const removed = await tx.execute<{ id: string; e164: string }>(sql`UPDATE suppression_entries SET removed_at = clock_timestamp(), removed_by = ${actor.userId}
      WHERE id = ${id} AND tenant_id = ${tenantId} AND removed_at IS NULL RETURNING id, e164`);
    if (!removed.length) return null;
    await logAccess(tx, { userId: actor.userId, action: "admin.suppression.remove", subject: `suppression:${id}`, req: actor.req,
      detail: { e164: removed[0].e164, reason: reason?.trim() || null } });
    const [entry] = await entriesById(tx, [id]);
    return entry;
  });
}

async function entriesById(tx: Tx, ids: string[]): Promise<SuppressionEntry[]> {
  const rows = await tx.execute<{ id: string; e164: string; scope: SuppressionEntry["scope"]; source: string; reason: string | null; added_by: string | null;
    effective_at: Date; interaction_id: string | null; removed_at: Date | null; removed_by: string | null; in_fennec: boolean }>(sql`
    SELECT s.id, s.e164, s.scope, s.source, s.reason, COALESCE(NULLIF(a.name, ''), a.email) AS added_by, s.effective_at, s.interaction_id,
      s.removed_at, COALESCE(NULLIF(r.name, ''), r.email, CASE s.removed_app WHEN 'fennec' THEN ${CUSTOMERS}::text END) AS removed_by,
      EXISTS (SELECT 1 FROM fennec_refusals t WHERE t.entry_id = s.id AND t.told_at IS NOT NULL) AS in_fennec
    FROM suppression_entries s LEFT JOIN users a ON a.id = s.added_by LEFT JOIN users r ON r.id = s.removed_by
    WHERE s.id IN (${sql.join(ids.map(i => sql`${i}`), sql`, `)})`);
  return rows.map(r => ({ id: r.id, number: displayCallerNumber(r.e164), e164: r.e164, scope: r.scope, source: r.source, reason: r.reason, addedBy: r.added_by,
    addedAt: new Date(r.effective_at).toISOString(), interactionId: r.interaction_id,
    removedAt: r.removed_at ? new Date(r.removed_at).toISOString() : null, removedBy: r.removed_by, inFennec: r.in_fennec }));
}

/** In the wrap-up's own decision, so it is in force before the agent can dial again. */
export async function recordObjection(tx: Tx, args: { tenantId: string; clientId: string; e164: string; userId: string; interactionId: string }): Promise<string | null> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`suppression:${args.tenantId}:${args.e164}`}))`);
  if (await inForce(tx, args.tenantId, args.clientId, args.e164)) return null;
  const id = newId("sup");
  await tx.execute(sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source, reason, added_by, interaction_id)
    VALUES (${id}, ${args.tenantId}, 'client', ${args.clientId}, ${args.e164}, 'objection', 'Asked not to be called again', ${args.userId}, ${args.interactionId})`);
  return id;
}
