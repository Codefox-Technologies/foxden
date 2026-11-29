import { sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type Tx } from "@/lib/db/client";
import { newId } from "@/lib/ids";
import { logAccess } from "@/lib/admin/access-log";
import { displayCallerNumber } from "@/lib/calls/display";
import { normaliseDialled, typedNumberIn } from "./number";

/**
 * The do-not-call list (plan 03 P2; SQL 0029 made the table, 0033 its provenance rule). Admission rule 5
 * (`lib/outbound/admission.ts`) reads it at the dial decision, when the agent's join is confirmed and at the executor's
 * fence just before sending, so an entry stops the very next call wherever it is in flight.
 *
 * Two ways in:
 *  - **An objection at wrap-up** ("Do not call"): written in the wrap-up's own decision (`recordObjection`), scoped to
 *    the client whose line made the call, with the call that holds the objection (POPIA 2025 regulations).
 *  - **An admin** (Settings → Do not call): scoped to the whole tenant, written with its access-log row in one
 *    transaction. Admins also remove entries.
 *
 * Entries are never deleted (0029) and never rewritten (0033): removal sets `removed_at` / `removed_by` once, and the
 * access log holds who did it and why. A number already on the list at a scope that covers the call is not added
 * twice.
 */
export interface SuppressionEntry {
  id: string; number: string; e164: string; scope: "tenant" | "client" | "campaign"; source: string; reason: string | null;
  addedBy: string | null; addedAt: string; interactionId: string | null; removedAt: string | null; removedBy: string | null;
}

/** 0100: a number typed without a country code is read in the tenant's home country; `suppressionPost` is South Africa's
 * reading, the shape the MCP tools describe. */
export const suppressionPostIn = (home: string) => z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), number: typedNumberIn(home), reason: z.string().trim().max(200).optional() }).strict(),
  z.object({ action: z.literal("remove"), id: z.string().regex(/^sup_[A-Za-z0-9]{16}$/), reason: z.string().trim().max(200).optional() }).strict(),
]);
export const suppressionPost = suppressionPostIn("ZA");

/** The tenant's list: in force first (newest first), then — with `removed` — the removed ones, newest removal first. */
export async function listSuppression(tenantId: string, opts: { removed?: boolean } = {}): Promise<SuppressionEntry[]> {
  const rows = await db.execute<{ id: string; e164: string; scope: SuppressionEntry["scope"]; source: string; reason: string | null; added_by: string | null;
    effective_at: Date; interaction_id: string | null; removed_at: Date | null; removed_by: string | null }>(sql`
    SELECT s.id, s.e164, s.scope, s.source, s.reason, COALESCE(NULLIF(a.name, ''), a.email) AS added_by, s.effective_at, s.interaction_id,
      s.removed_at, COALESCE(NULLIF(r.name, ''), r.email) AS removed_by
    FROM suppression_entries s LEFT JOIN users a ON a.id = s.added_by LEFT JOIN users r ON r.id = s.removed_by
    WHERE s.tenant_id = ${tenantId} AND ${opts.removed ? sql`TRUE` : sql`s.removed_at IS NULL`}
    ORDER BY (s.removed_at IS NULL) DESC, COALESCE(s.removed_at, s.effective_at) DESC, s.version DESC LIMIT 1000`);
  return rows.map(r => ({ id: r.id, number: displayCallerNumber(r.e164), e164: r.e164, scope: r.scope, source: r.source, reason: r.reason, addedBy: r.added_by,
    addedAt: new Date(r.effective_at).toISOString(), interactionId: r.interaction_id,
    removedAt: r.removed_at ? new Date(r.removed_at).toISOString() : null, removedBy: r.removed_by }));
}

/** An entry in force for this number that covers a call of `clientId` (the tenant's, or the client's). */
async function inForce(tx: Tx, tenantId: string, clientId: string | null, e164: string): Promise<string | null> {
  const [row] = await tx.execute<{ id: string }>(sql`SELECT id FROM suppression_entries WHERE tenant_id = ${tenantId} AND e164 = ${e164}
    AND removed_at IS NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())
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
    effective_at: Date; interaction_id: string | null; removed_at: Date | null; removed_by: string | null }>(sql`
    SELECT s.id, s.e164, s.scope, s.source, s.reason, COALESCE(NULLIF(a.name, ''), a.email) AS added_by, s.effective_at, s.interaction_id,
      s.removed_at, COALESCE(NULLIF(r.name, ''), r.email) AS removed_by
    FROM suppression_entries s LEFT JOIN users a ON a.id = s.added_by LEFT JOIN users r ON r.id = s.removed_by
    WHERE s.id IN (${sql.join(ids.map(i => sql`${i}`), sql`, `)})`);
  return rows.map(r => ({ id: r.id, number: displayCallerNumber(r.e164), e164: r.e164, scope: r.scope, source: r.source, reason: r.reason, addedBy: r.added_by,
    addedAt: new Date(r.effective_at).toISOString(), interactionId: r.interaction_id,
    removedAt: r.removed_at ? new Date(r.removed_at).toISOString() : null, removedBy: r.removed_by }));
}

/**
 * "Do not call" at wrap-up: the callee's objection, in the wrap-up's own decision — so it is in force before the
 * agent can dial again. Scoped to the client whose line made the call; the call is the evidence. Null when the number
 * is already on the list at a scope covering that client.
 */
export async function recordObjection(tx: Tx, args: { tenantId: string; clientId: string; e164: string; userId: string; interactionId: string }): Promise<string | null> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`suppression:${args.tenantId}:${args.e164}`}))`);
  if (await inForce(tx, args.tenantId, args.clientId, args.e164)) return null;
  const id = newId("sup");
  await tx.execute(sql`INSERT INTO suppression_entries (id, tenant_id, scope, scope_id, e164, source, reason, added_by, interaction_id)
    VALUES (${id}, ${args.tenantId}, 'client', ${args.clientId}, ${args.e164}, 'objection', 'Asked not to be called again', ${args.userId}, ${args.interactionId})`);
  return id;
}
