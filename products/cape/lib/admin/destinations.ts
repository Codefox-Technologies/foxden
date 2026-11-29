import { and, eq, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db } from "@/lib/db/client";
import { transferDestinations } from "@/lib/db/schema/hold-transfer";
import { clients, numbers } from "@/lib/db/schema/scope";
import { newId } from "@/lib/ids";
import { logAccess } from "./access-log";
import { typedNumberIn } from "@/lib/outbound/number";

/**
 * External transfer destinations (0018; `02` PR-3c's M1 destination
 * allow-list, `05` TR-4 condition 1). The only numbers an agent can transfer a
 * caller to: an agent picks one of these by name, never types a number, and
 * the engine and the executor's fence both re-read the row. Admin-only.
 *
 * M1 has one client per tenant, so the list is the tenant's sole client's
 * (like the queue, it refuses to guess past one). Removing archives the row:
 * the transfers that used it keep their reference, and an origination already
 * committed to it is refused at the fence from then on. The number itself is
 * not editable — a different number is a different destination.
 */
export interface AdminDestination { id: string; label: string; e164: string; maxMinutes: number; createdAt: string }
const shape = (d: typeof transferDestinations.$inferSelect): AdminDestination =>
  ({ id: d.id, label: d.label, e164: d.e164, maxMinutes: d.maxMinutes, createdAt: d.createdAt.toISOString() });

/** The number is read as Do not call and the dial pad read one (`typedNumberIn`: in the tenant's home country,
 * 0100), and kept as its E.164. `destinationCreate` is South Africa's reading, the shape the MCP tool describes. */
export const destinationCreateIn = (home: string) => z.object({
  label: z.string().trim().min(1).max(80),
  e164: typedNumberIn(home),
  maxMinutes: z.number().int().min(1).max(120).default(30),
}).strict();
export const destinationCreate = destinationCreateIn("ZA");
export const destinationPatch = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  maxMinutes: z.number().int().min(1).max(120).optional(),
}).strict();

export async function soleClient(tenantId: string): Promise<string | "ambiguous"> {
  const owned = await db.select({ id: clients.id }).from(clients).where(eq(clients.tenantId, tenantId)).limit(2);
  return owned.length === 1 ? owned[0].id : "ambiguous";
}

export async function listDestinations(tenantId: string): Promise<AdminDestination[]> {
  const rows = await db.select().from(transferDestinations).where(and(eq(transferDestinations.tenantId, tenantId), sql`${transferDestinations.archivedAt} IS NULL`))
    .orderBy(transferDestinations.label, transferDestinations.id);
  return rows.map(shape);
}

export type CreateResult = { status: "ok"; destination: AdminDestination } | { status: "exists" } | { status: "own_number" };

export async function addDestination(actor: { userId: string; req: Request }, scope: { tenantId: string; clientId: string },
  input: { label: string; e164: string; maxMinutes?: number }): Promise<CreateResult> {
  return db.transaction(async tx => {
    // A transfer to one of our own inbound numbers would ring back into this
    // call centre as a new, separately billed call: refused.
    const own = await tx.select({ id: numbers.id }).from(numbers).where(eq(numbers.e164, input.e164)).limit(1);
    if (own.length) return { status: "own_number" } as const;
    const [row] = await tx.insert(transferDestinations).values({ id: newId("xtd"), tenantId: scope.tenantId, clientId: scope.clientId,
      label: input.label, e164: input.e164, maxMinutes: input.maxMinutes ?? 30, createdBy: actor.userId }).onConflictDoNothing().returning();
    if (!row) return { status: "exists" } as const;
    await logAccess(tx, { userId: actor.userId, action: "admin.transfer_destination.add", subject: `transfer_destination:${row.id}`, req: actor.req,
      detail: { label: row.label, e164: row.e164, maxMinutes: row.maxMinutes } });
    return { status: "ok", destination: shape(row) } as const;
  });
}

export async function patchDestination(actor: { userId: string; req: Request }, tenantId: string, id: string,
  patch: z.infer<typeof destinationPatch>): Promise<AdminDestination | null> {
  return db.transaction(async tx => {
    const [row] = await tx.update(transferDestinations).set({ ...(patch.label !== undefined ? { label: patch.label } : {}),
      ...(patch.maxMinutes !== undefined ? { maxMinutes: patch.maxMinutes } : {}) })
      .where(and(eq(transferDestinations.id, id), eq(transferDestinations.tenantId, tenantId), sql`${transferDestinations.archivedAt} IS NULL`)).returning();
    if (!row) return null;
    await logAccess(tx, { userId: actor.userId, action: "admin.transfer_destination.update", subject: `transfer_destination:${id}`, req: actor.req, detail: { ...patch } });
    return shape(row);
  });
}

export async function removeDestination(actor: { userId: string; req: Request }, tenantId: string, id: string): Promise<boolean> {
  return db.transaction(async tx => {
    const [row] = await tx.update(transferDestinations).set({ archivedAt: sql`clock_timestamp()`, archivedBy: actor.userId })
      .where(and(eq(transferDestinations.id, id), eq(transferDestinations.tenantId, tenantId), sql`${transferDestinations.archivedAt} IS NULL`)).returning();
    if (!row) return false;
    await logAccess(tx, { userId: actor.userId, action: "admin.transfer_destination.remove", subject: `transfer_destination:${id}`, req: actor.req,
      detail: { label: row.label, e164: row.e164 } });
    return true;
  });
}
