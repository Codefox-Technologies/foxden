import { and, eq, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { db, type DbOrTx } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { clients } from "@/lib/db/schema/scope";
import { logAccess } from "./access-log";

/**
 * Founder decision D3 (plan 04 Phase 4): agents are told when a lead listens to their call — `always`, the default for
 * every client. An admin may switch ONE client to silent listening (`silent-listen-allowed`) only by confirming, in
 * their own words, that the client's agents were told in writing that leads may listen without notice (POPIA's
 * monitoring disclosure). The statement, who gave it and when are kept on the client (0050's CHECK refuses silent
 * listening without them) and in the access log. Whisper and barge always tell the agent, whatever this says.
 */
export const CONFIRMATION_MIN = 20, CONFIRMATION_MAX = 500;
export interface ClientMonitoring { id: string; name: string; notice: "always" | "silent-listen-allowed"; confirmedBy: string | null;
  confirmedAt: string | null; confirmation: string | null }

export const monitoringPut = z.discriminatedUnion("notice", [
  z.object({ notice: z.literal("always") }).strict(),
  z.object({ notice: z.literal("silent-listen-allowed"), confirmation: z.string().trim().min(CONFIRMATION_MIN).max(CONFIRMATION_MAX) }).strict(),
]);

export async function listMonitoring(tenantId: string, q: DbOrTx = db): Promise<ClientMonitoring[]> {
  const rows = await q.select({ id: clients.id, name: clients.name, notice: clients.monitoringNotice, by: users.name, byEmail: users.email,
    at: clients.monitoringDisclosureConfirmedAt, text: clients.monitoringDisclosureText }).from(clients)
    .leftJoin(users, eq(users.id, clients.monitoringDisclosureConfirmedBy)).where(eq(clients.tenantId, tenantId)).orderBy(clients.name, clients.id);
  return rows.map(r => ({ id: r.id, name: r.name, notice: r.notice, confirmedBy: r.by || r.byEmail || null,
    confirmedAt: r.at ? new Date(r.at).toISOString() : null, confirmation: r.text ?? null }));
}

/** One client's notice, set with its access-log row in one transaction. Null: no such client in this tenant. */
export async function putMonitoring(actor: { userId: string; req: Request }, tenantId: string, clientId: string,
  input: z.infer<typeof monitoringPut>): Promise<ClientMonitoring | null> {
  return db.transaction(async tx => {
    const [before] = await tx.select().from(clients).where(and(eq(clients.id, clientId), eq(clients.tenantId, tenantId))).for("update");
    if (!before) return null;
    const silent = input.notice === "silent-listen-allowed";
    await tx.update(clients).set(silent
      ? { monitoringNotice: "silent-listen-allowed", monitoringDisclosureConfirmedBy: actor.userId, monitoringDisclosureConfirmedAt: sql`clock_timestamp()`,
        monitoringDisclosureText: input.confirmation }
      : { monitoringNotice: "always" }).where(eq(clients.id, clientId));
    await logAccess(tx, { userId: actor.userId, action: "admin.monitoring_notice.update", subject: `client:${clientId}`, req: actor.req,
      detail: { before: before.monitoringNotice, after: input.notice, ...(silent ? { confirmation: input.confirmation } : {}) } });
    const [after] = (await listMonitoring(tenantId, tx)).filter(c => c.id === clientId);
    return after ?? null;
  });
}
