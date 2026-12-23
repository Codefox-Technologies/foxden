import { and, eq, sql } from "drizzle-orm";
import type { CapeLeadRequest, CapeLeadResponse } from "@codefox/shared/contracts/contact-lookup.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { leads, webhookDeliveries } from "@/db/schema";
import { decideAccess } from "@/modules/access/feed";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { splitName } from "@/modules/capture/service";
import { createInboundLead } from "@/modules/leads/service";
import { defaultPipeline } from "@/modules/pipelines/service";

/** The timeline badge reads it (`lib/activity-source.ts`), and the delivery row is filed under it. */
const CAPE_SOURCE = "cape";
/** A key of its own, beside the call's own deliveries (`cape:call.completed:<id>`). */
const leadKey = (callId: string) => `cape:lead:${callId}`;

const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

/**
 * Through the same `createInboundLead` a form takes, so duplicates are handled the same way. Owned by
 * whoever pressed it in Cape only when they may open Fennec themselves, else routed; the audit row names
 * the presser either way. Idempotent per call: the first press is kept as a `webhook_deliveries` row under
 * a lock on its key, so a second press, or two at once, returns the same lead.
 */
export async function leadFromCapeCall(db: Db, input: CapeLeadRequest): Promise<CapeLeadResponse> {
  const known = await activeUserIdByEmail(db, input.staffEmail);
  const presser = known && (await decideAccess(known)).allow ? known : null;
  return db.transaction(async (tx) => {
    const key = leadKey(input.callId);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const [done] = await tx
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.source, CAPE_SOURCE), eq(webhookDeliveries.idempotencyKey, key)))
      .limit(1);
    const earlier = typeof done?.payload.leadId === "string" ? done.payload.leadId : null;
    if (earlier) {
      const [lead] = await tx.select({ id: leads.id, contactId: leads.contactId }).from(leads).where(eq(leads.id, earlier)).limit(1);
      if (lead) return { leadId: lead.id, contactId: lead.contactId, url: `${origin()}/leads/${lead.id}`, created: false };
      // The lead was deleted since: this press makes a new one.
    }

    const pipeline = await defaultPipeline(tx);
    if (!pipeline) throw new Error("This instance has no pipeline: run npm run db:bootstrap on its server to set one up.");
    const { firstName, lastName } = splitName(input.name ?? input.e164);
    const result = await createInboundLead(tx, {
      firstName,
      lastName,
      phone: input.e164,
      brandId: pipeline.brandId,
      source: "manual",
      sourceDetail: "cape-call",
      ownerId: presser,
    });

    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: result.contactId,
      contactId: result.contactId,
      title: "From a Cape call",
      payload: { source: CAPE_SOURCE, leadId: result.leadId, callId: input.callId, url: input.callUrl },
    });
    await writeAudit(tx, {
      actorUserId: presser,
      action: "lead.from_cape",
      entityType: "lead",
      entityId: result.leadId,
      after: { callId: input.callId, created: result.createdLead, addedBy: input.staffEmail },
    });
    const payload = { leadId: result.leadId, contactId: result.contactId };
    await tx
      .insert(webhookDeliveries)
      .values({ id: newId("whd"), source: CAPE_SOURCE, idempotencyKey: key, payload, status: "processed", processedAt: new Date() })
      .onConflictDoUpdate({ target: [webhookDeliveries.source, webhookDeliveries.idempotencyKey], set: { payload, processedAt: new Date() } });

    return { leadId: result.leadId, contactId: result.contactId, url: `${origin()}/leads/${result.leadId}`, created: result.createdLead };
  });
}
