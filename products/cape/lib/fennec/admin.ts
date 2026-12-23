import { and, eq, sql } from "drizzle-orm";
import { z } from "zod/v3";
import { logAccess } from "@/lib/admin/access-log";
import { displayCallerNumber } from "@/lib/calls/display";
import { env, type Env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { clients } from "@/lib/db/schema/scope";
import { fennecLinks } from "@/lib/db/schema/fennec";
import { announceLinkOrgChanged } from "@/lib/suite-events/calls";
import { sendAgain } from "./deliver";
import { testConnection } from "./lookup";
import { savedPeopleToOffer } from "./offer-contacts";
import { capeOrigin, clientLinks, fennecPeer, putLink, type ClientLinkView } from "./settings";

/**
 * Settings → Recording and AI (plan 06 P1): each client's switch, its Fennec org id, Test connection, and the deliveries — with
 * Send again for one that died. Admin only; every change and test is in the access log, in the change's transaction.
 */
export interface FennecDelivery {
  id: string; type: "call.completed" | "call.analyzed" | "call.deleted"; interactionId: string; clientName: string;
  direction: "inbound" | "outbound"; number: string | null; trigger: string | null; state: "pending" | "delivered" | "dead";
  attempts: number; lastCode: string | null; createdAt: string; deliveredAt: string | null; deadAt: string | null;
}
export interface FennecView {
  /** The pair secret and Fennec's address are both set on this server. */
  configured: boolean; fennecOrigin: string | null; capeOrigin: string;
  clients: ClientLinkView[]; deliveries: FennecDelivery[]; counts: { pending: number; delivered: number; dead: number };
  /** Saved people of linked clients that Fennec has not been offered (`offer-contacts.ts`). */
  savedPeople: number;
}

export async function fennecView(tenantId: string, e: Env = env()): Promise<FennecView> {
  const peer = fennecPeer(e);
  const rows = await db.execute<{ id: string; event_type: FennecDelivery["type"]; interaction_id: string; client_name: string; direction: FennecDelivery["direction"];
    e164: string | null; trigger: string | null; state: FennecDelivery["state"]; attempts: number; last_code: string | null; created_at: Date;
    delivered_at: Date | null; dead_at: Date | null }>(sql`
    SELECT d.id, d.event_type, d.interaction_id, c.name AS client_name, i.direction, cn.e164, d.trigger, d.state, d.attempts, d.last_code,
      d.created_at, d.delivered_at, d.dead_at
    FROM fennec_deliveries d JOIN interactions i ON i.id = d.interaction_id JOIN clients c ON c.id = d.client_id
    LEFT JOIN caller_numbers cn ON cn.interaction_id = d.interaction_id AND cn.number_class = 'presented'
    WHERE d.tenant_id = ${tenantId}
    -- The dead first (they want a person), then the newest.
    ORDER BY (d.state = 'dead') DESC, d.created_at DESC LIMIT 100`);
  // "Calls in Fennec" counts calls, not deliveries: one per call Fennec took (`call.completed`), less those it has since
  // been told to delete — an analysed call was two, and a deleted one still counted. Pending and dead stay deliveries.
  const [counts] = await db.execute<{ pending: number; delivered: number; dead: number }>(sql`
    WITH deleted AS (SELECT DISTINCT interaction_id FROM fennec_deliveries WHERE tenant_id = ${tenantId} AND event_type = 'call.deleted' AND state = 'delivered')
    SELECT count(*) FILTER (WHERE d.state = 'pending')::int AS pending,
      count(DISTINCT d.interaction_id) FILTER (WHERE d.state = 'delivered' AND d.event_type = 'call.completed' AND x.interaction_id IS NULL)::int AS delivered,
      count(*) FILTER (WHERE d.state = 'dead')::int AS dead
    FROM fennec_deliveries d LEFT JOIN deleted x ON x.interaction_id = d.interaction_id WHERE d.tenant_id = ${tenantId}`);
  const at = (d: Date | null) => d ? new Date(d).toISOString() : null;
  return { configured: !!peer, fennecOrigin: peer?.origin ?? null, capeOrigin: capeOrigin(e), clients: await clientLinks(tenantId, e),
    counts: counts ?? { pending: 0, delivered: 0, dead: 0 }, savedPeople: await savedPeopleToOffer(tenantId, e),
    deliveries: rows.map(r => ({ id: r.id, type: r.event_type, interactionId: r.interaction_id, clientName: r.client_name, direction: r.direction,
      number: r.e164 ? displayCallerNumber(r.e164) : null, trigger: r.trigger, state: r.state, attempts: r.attempts, lastCode: r.last_code,
      createdAt: at(r.created_at)!, deliveredAt: at(r.delivered_at), deadAt: at(r.dead_at) })) };
}

export const linkPut = z.object({
  enabled: z.boolean(),
  orgId: z.string().trim().regex(/^[A-Za-z0-9_.:-]{1,120}$/, "Letters, digits and _ . : - only, like org_codefox_ai."),
}).strict();

export async function saveLink(actor: { userId: string; req: Request }, tenantId: string, clientId: string, body: z.infer<typeof linkPut>,
  e: Env = env()): Promise<"ok" | "not_found" | "not_configured"> {
  // Switching on needs the server's half; switching off never does.
  if (body.enabled && !fennecPeer(e)) return "not_configured";
  return db.transaction(async tx => {
    const [was] = await tx.select({ orgId: fennecLinks.orgId }).from(fennecLinks).where(eq(fennecLinks.clientId, clientId)).for("update");
    const done = await putLink(tx, { tenantId, clientId, enabled: body.enabled, orgId: body.orgId, userId: actor.userId });
    // H14: a link that now names another organisation takes back the calls told under the old one (a mere off and on
    // keeps them: lib/suite-events/calls.ts).
    const takenBack = done === "ok" && was && was.orgId !== body.orgId ? await announceLinkOrgChanged(tx, clientId, was.orgId) : 0;
    if (done === "ok") await logAccess(tx, { userId: actor.userId, action: "admin.fennec.update", subject: `client:${clientId}`, req: actor.req,
      detail: { enabled: body.enabled, orgId: body.orgId, ...(takenBack ? { takenBack } : {}) } });
    return done;
  });
}

export async function runTest(actor: { userId: string; req: Request }, tenantId: string, clientId: string, e: Env = env()):
  Promise<{ ok: boolean; detail: string } | null> {
  const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.id, clientId), eq(clients.tenantId, tenantId)));
  if (!client) return null;
  const result = await testConnection({ env: e });
  await db.transaction(async tx => {
    await tx.update(fennecLinks).set({ testedAt: sql`clock_timestamp()`, testOk: result.ok, testDetail: result.detail.slice(0, 200) })
      .where(eq(fennecLinks.clientId, clientId));
    await logAccess(tx, { userId: actor.userId, action: "admin.fennec.test", subject: `client:${clientId}`, req: actor.req, detail: { ok: result.ok } });
  });
  return result;
}

export async function resend(actor: { userId: string; req: Request }, tenantId: string, deliveryId: string) {
  return db.transaction(async tx => {
    const r = await sendAgain(tx, tenantId, deliveryId);
    if (r === "queued") await logAccess(tx, { userId: actor.userId, action: "admin.fennec.resend", subject: `fennec_delivery:${deliveryId}`, req: actor.req });
    return r;
  });
}
