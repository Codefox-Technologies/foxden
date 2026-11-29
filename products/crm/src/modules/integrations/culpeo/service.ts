import { and, eq, isNull, sql } from "drizzle-orm";
import {
  CULPEO_LOOKUP_MAX_MATCHES,
  type CulpeoLeadRequest,
  type CulpeoLeadResponse,
  type CulpeoMatch,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { companies, contacts, deals, leads, pipelineStages, webhookDeliveries } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { splitName } from "@/modules/capture/service";
import { openDealForContact } from "@/modules/deals/contacts";
import { createInboundLead, openWorkingLead } from "@/modules/leads/service";
import { defaultStageLabel } from "@/modules/leads/stage-labels";
import { defaultPipeline } from "@/modules/pipelines/service";
import { leadStages } from "@/modules/settings/option-lists";

/** The trace's source: the timeline badge reads it (`lib/activity-source.ts`), and the delivery row is keyed by it. */
export const CULPEO_SOURCE = "culpeo";

const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

/**
 * Who Fennec has on an email, for Culpeo's conversation panel (FNC-550): each live contact with that address, with
 * their open deal (title and stage), else their lead still being worked (its stage's word), and the record a person
 * would open: the deal, else the lead, else the contact. At most five, by name; Culpeo shows how many and lets the
 * person pick. Archived contacts are left out.
 */
export async function findPeopleForCulpeo(db: DbOrTx, email: string): Promise<CulpeoMatch[]> {
  const rows = await db
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, company: companies.name, companyId: companies.id })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(and(eq(contacts.normalizedEmail, email.trim().toLowerCase()), isNull(contacts.archivedAt)))
    .orderBy(contacts.firstName, contacts.lastName, contacts.id)
    .limit(CULPEO_LOOKUP_MAX_MATCHES);
  if (!rows.length) return [];

  const words = new Map((await leadStages(db)).map((s) => [s.key, s.label]));
  const out: CulpeoMatch[] = [];
  for (const r of rows) {
    const open = await openDealForContact(db, r.id);
    const [deal] = open
      ? await db
          .select({ id: deals.id, title: deals.title, stage: pipelineStages.name })
          .from(deals)
          .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
          .where(eq(deals.id, open.id))
          .limit(1)
      : [];
    const lead = deal ? undefined : await openWorkingLead(db, r.id);
    const path = deal ? `/deals/${deal.id}` : lead ? `/leads/${lead.id}` : `/contacts/${r.id}`;
    out.push({
      contactId: r.id,
      name: `${r.firstName} ${r.lastName}`.trim() || r.firstName,
      company: r.company ?? null,
      companyId: r.companyId ?? null,
      deal: deal ? { title: deal.title, stage: deal.stage } : null,
      lead: lead ? { status: words.get(lead.status) ?? defaultStageLabel(lead.status) } : null,
      url: `${origin()}${encodeURI(path)}`,
    });
  }
  return out;
}

/**
 * "Add as a lead" from a Culpeo conversation (FNC-550): an inbound lead, through the same `createInboundLead` the
 * website form takes, so its duplicate handling is the form's: a person already here by that email is the contact
 * the lead opens on, and a person with a lead still being worked gets the message on that lead instead of a second
 * one. The lead is the website's channel (a web chat is the site's), its detail `culpeo-chat`; it is owned by the
 * Fennec user with the email of the Culpeo person who pressed it, else nobody, and the team's routing decides, as
 * for every inbound lead. A trace on the person's timeline says it came from a Culpeo chat and links back.
 *
 * Idempotent per conversation: the first press is kept as a `webhook_deliveries` row (source `culpeo`, keyed by the
 * conversation id), under a lock on that id, so a second press, or two at once, returns the same lead.
 */
export async function leadFromCulpeoChat(db: Db, input: CulpeoLeadRequest): Promise<CulpeoLeadResponse> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`culpeo-lead:${input.conversationId}`}))`);
    const [done] = await tx
      .select({ id: webhookDeliveries.id, payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.source, CULPEO_SOURCE), eq(webhookDeliveries.idempotencyKey, input.conversationId)))
      .limit(1);
    const earlier = typeof done?.payload.leadId === "string" ? done.payload.leadId : null;
    if (earlier) {
      const [lead] = await tx.select({ id: leads.id, contactId: leads.contactId }).from(leads).where(eq(leads.id, earlier)).limit(1);
      if (lead) return { leadId: lead.id, contactId: lead.contactId, url: `${origin()}/leads/${lead.id}`, created: false };
      // The lead was deleted since: this press makes a new one, and the row below points at it.
    }

    const pipeline = await defaultPipeline(tx);
    if (!pipeline) throw new Error("This instance has no pipeline: run npm run db:bootstrap on its server to set one up.");
    const presser = input.staffEmail ? await activeUserIdByEmail(tx, input.staffEmail) : null;
    const { firstName, lastName } = splitName(input.name);
    const result = await createInboundLead(tx, {
      firstName,
      lastName,
      email: input.email,
      companyName: input.company ?? undefined,
      brandId: pipeline.brandId,
      source: "website",
      sourceDetail: "culpeo-chat",
      message: input.message,
      ownerId: presser,
    });

    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: result.contactId,
      contactId: result.contactId,
      title: "From a Culpeo chat",
      payload: { source: CULPEO_SOURCE, leadId: result.leadId, conversationId: input.conversationId, url: input.conversationUrl },
    });
    await writeAudit(tx, {
      actorUserId: presser,
      action: "lead.from_culpeo",
      entityType: "lead",
      entityId: result.leadId,
      after: { conversationId: input.conversationId, created: result.createdLead },
    });
    const payload = { leadId: result.leadId, contactId: result.contactId };
    await tx
      .insert(webhookDeliveries)
      .values({ id: newId("whd"), source: CULPEO_SOURCE, idempotencyKey: input.conversationId, payload, status: "processed", processedAt: new Date() })
      .onConflictDoUpdate({ target: [webhookDeliveries.source, webhookDeliveries.idempotencyKey], set: { payload, processedAt: new Date() } });

    return { leadId: result.leadId, contactId: result.contactId, url: `${origin()}/leads/${result.leadId}`, created: result.createdLead };
  });
}
