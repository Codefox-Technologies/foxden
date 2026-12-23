import { and, desc, eq, isNull, lte, sql } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import {
  CULPEO_LOOKUP_MAX_MATCHES,
  type CulpeoLeadRequest,
  type CulpeoLeadResponse,
  type CulpeoMatch,
} from "@codefox/shared/contracts/culpeo-fennec.ts";
import { newId } from "@/common/ids";
import { env, features } from "@/config/env";
import type { Db, DbOrTx } from "@/db/client";
import { activities, calls, companies, contacts, deals, leads, pipelineStages, webhookDeliveries } from "@/db/schema";
import { arcticMeetingLinkFromPayload } from "@/lib/arctic-display";
import { decideAccess } from "@/modules/access/feed";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { splitName } from "@/modules/capture/service";
import { standingOf } from "@/modules/contacts/standing";
import { openDealForContact } from "@/modules/deals/contacts";
import { createInboundLead, openWorkingLead } from "@/modules/leads/service";
import { defaultStageLabel } from "@/modules/leads/stage-labels";
import { defaultPipeline } from "@/modules/pipelines/service";
import { leadStages } from "@/modules/settings/option-lists";

/** The timeline badge reads it (`lib/activity-source.ts`), and the delivery row is keyed by it. */
const CULPEO_SOURCE = "culpeo";

const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

type LastTouch = NonNullable<CulpeoMatch["lastMeeting"]>;

/**
 * The last meeting Arctic filed here and the last call Cape carried, each with its date and link. A call
 * Cape has since deleted is passed over. Left out where Fennec has none or does not know that product's
 * address.
 */
async function lastTouches(db: DbOrTx, contactId: string, now: Date): Promise<{ lastMeeting?: LastTouch; lastCall?: LastTouch }> {
  const arcticOrigin = originFor("recall", process.env);
  const [meeting] = arcticOrigin
    ? await db
        .select({ at: activities.occurredAt, payload: activities.payload })
        .from(activities)
        .where(and(eq(activities.contactId, contactId), eq(activities.kind, "meeting"), sql`${activities.payload}->>'source' = 'recall'`, lte(activities.occurredAt, now)))
        .orderBy(desc(activities.occurredAt))
        .limit(1)
    : [];
  const meetingUrl = meeting ? arcticMeetingLinkFromPayload(meeting.payload, arcticOrigin) : null;

  const capeOrigin = features.capeLink() ? env().CAPE_ORIGIN?.replace(/\/+$/, "") : null;
  const [call] = capeOrigin
    ? await db
        .select({ at: calls.startedAt, id: calls.providerCallId })
        .from(calls)
        .where(and(eq(calls.contactId, contactId), eq(calls.provider, "cape"), sql`NOT coalesce(${calls.payload} ? 'erasedAt', false)`, lte(calls.startedAt, now)))
        .orderBy(desc(calls.startedAt))
        .limit(1)
    : [];

  return {
    ...(meeting && meetingUrl ? { lastMeeting: { at: meeting.at.toISOString(), url: meetingUrl } } : {}),
    ...(call && capeOrigin ? { lastCall: { at: call.at.toISOString(), url: `${capeOrigin}/calls/${encodeURIComponent(call.id)}` } } : {}),
  };
}

/**
 * At most five, by name; archived contacts are left out. The link is to the open deal, else the lead still
 * being worked, else the contact. The last meeting and call are added only when the support person looking
 * (`reader`) may open Fennec themselves.
 */
export async function findPeopleForCulpeo(db: DbOrTx, email: string, opts: { reader?: string; owner?: boolean; now?: Date } = {}): Promise<CulpeoMatch[]> {
  const rows = await db
    .select({ id: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, company: companies.name, companyId: companies.id })
    .from(contacts)
    .leftJoin(companies, eq(companies.id, contacts.companyId))
    .where(and(eq(contacts.normalizedEmail, email.trim().toLowerCase()), isNull(contacts.archivedAt)))
    .orderBy(contacts.firstName, contacts.lastName, contacts.id)
    .limit(CULPEO_LOOKUP_MAX_MATCHES);
  if (!rows.length) return [];

  const reader = opts.reader ? await activeUserIdByEmail(db, opts.reader) : null;
  const touches = reader !== null && (await decideAccess(reader)).allow;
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
      ...(opts.owner ? { ownerEmail: await ownerWhoMayLook(db, r.id) } : {}),
      ...(touches ? await lastTouches(db, r.id, opts.now ?? new Date()) : {}),
    });
  }
  return out;
}

/** Only while they may still open Fennec themselves. */
async function ownerWhoMayLook(db: DbOrTx, contactId: string): Promise<string | null> {
  const { ownerEmail } = await standingOf(db, contactId);
  const id = ownerEmail ? await activeUserIdByEmail(db, ownerEmail) : null;
  return id && (await decideAccess(id)).allow ? ownerEmail : null;
}

/**
 * Through the same `createInboundLead` the website form takes, so duplicates are handled the same way.
 * Owned by the Fennec user with the presser's email, else routed. Idempotent per conversation: the first
 * press is kept as a `webhook_deliveries` row under a lock on the conversation id, so a second press, or
 * two at once, returns the same lead.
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
      // The lead was deleted since: this press makes a new one.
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
