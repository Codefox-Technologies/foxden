import { and, eq, isNull, sql } from "drizzle-orm";
import {
  growthMentionTitle,
  type GrowthLeadRequest,
  type GrowthLeadResponse,
  type GrowthNoteRequest,
  type GrowthNoteResponse,
} from "@codefox/shared/contracts/growth-fennec.ts";
import { newId } from "@/common/ids";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { activities, contacts, leads, users, webhookDeliveries } from "@/db/schema";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { activeUserIdByEmail } from "@/modules/auth/members";
import { splitName } from "@/modules/capture/service";
import { createInboundLead } from "@/modules/leads/service";
import { defaultPipeline } from "@/modules/pipelines/service";
import { intakeLeadSource } from "@/modules/settings/registry";

/**
 * Only ever by a person's press in Growth, never by a rule, and each once. A lead is made under a lock on
 * the mention, and the delivery row makes a second press answer the same lead. A note is once per mention
 * and contact (key `<mention>:<contact>`).
 */
const LEAD_SOURCE = "growth-mention";
const NOTE_SOURCE = "growth-note";

const origin = () => env().APP_ORIGIN.replace(/\/+$/, "");

/**
 * The user for the trace and the audit row may be an agent; the owner is only ever a person. Routing skips
 * a lead that has an owner, and nobody works an agent's leads.
 */
export async function presserOf(tx: Parameters<typeof activeUserIdByEmail>[0], address: string | null | undefined) {
  const actor = address ? await activeUserIdByEmail(tx, address) : null;
  if (!actor) return { actor: null, owner: null };
  const [row] = await tx.select({ kind: users.kind }).from(users).where(eq(users.id, actor)).limit(1);
  return { actor, owner: row?.kind === "person" ? actor : null };
}

function messageOf(input: GrowthLeadRequest): string {
  const who = input.handle ? `${input.name} (${input.handle})` : input.name;
  return [...(input.note ? [input.note] : []), `${who} wrote on ${input.source}:`, input.words.trim() || "(no words were kept)", `On ${input.source}: ${input.mentionUrl}`, ...(input.profileUrl ? [`Their profile: ${input.profileUrl}`] : []), `In Swift: ${input.itemUrl}`].join("\n\n");
}

export async function leadFromGrowthMention(db: Db, input: GrowthLeadRequest): Promise<GrowthLeadResponse> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`growth-mention:${input.mentionId}`}))`);
    const [done] = await tx
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.source, LEAD_SOURCE), eq(webhookDeliveries.idempotencyKey, input.mentionId)))
      .limit(1);
    const earlier = typeof done?.payload.leadId === "string" ? done.payload.leadId : null;
    if (earlier) {
      const [lead] = await tx.select({ id: leads.id, contactId: leads.contactId }).from(leads).where(eq(leads.id, earlier)).limit(1);
      if (lead) return { leadId: lead.id, contactId: lead.contactId, url: `${origin()}/leads/${lead.id}`, created: false };
      // The lead was deleted since: this press makes a new one.
    }

    const pipeline = await defaultPipeline(tx);
    if (!pipeline) throw new Error("This instance has no pipeline: run npm run db:bootstrap on its server to set one up.");
    const { actor: presser, owner } = await presserOf(tx, input.staffEmail);
    const { firstName, lastName } = splitName(input.name);
    const result = await createInboundLead(tx, {
      firstName,
      lastName,
      email: input.email,
      companyName: input.company ?? undefined,
      brandId: pipeline.brandId,
      source: "manual",
      sourceDetail: `growth-mention:${input.source}`,
      // A value off this instance's list arrives as none, with a log line.
      leadSource: (await intakeLeadSource(tx, input.leadSource || null)) ?? undefined,
      message: messageOf(input),
      ownerId: owner,
    });

    await recordActivity(tx, {
      kind: "system",
      subjectType: "contact",
      subjectId: result.contactId,
      contactId: result.contactId,
      actorUserId: presser,
      title: growthMentionTitle(input.source),
      payload: { source: "growth", leadId: result.leadId, mentionId: input.mentionId, url: input.itemUrl },
    });
    await writeAudit(tx, {
      actorUserId: presser,
      action: "lead.from_growth_mention",
      entityType: "lead",
      entityId: result.leadId,
      after: { mentionId: input.mentionId, created: result.createdLead },
    });
    const payload = { leadId: result.leadId, contactId: result.contactId };
    await tx
      .insert(webhookDeliveries)
      .values({ id: newId("whd"), source: LEAD_SOURCE, idempotencyKey: input.mentionId, payload, status: "processed", processedAt: new Date() })
      .onConflictDoUpdate({ target: [webhookDeliveries.source, webhookDeliveries.idempotencyKey], set: { payload, processedAt: new Date() } });

    return { leadId: result.leadId, contactId: result.contactId, url: `${origin()}/leads/${result.leadId}`, created: result.createdLead };
  });
}

/** Once per mention and contact; null when that contact is not here, or archived. */
export async function noteFromGrowthMention(db: Db, input: GrowthNoteRequest): Promise<GrowthNoteResponse | null> {
  const key = `${input.mentionId}:${input.contactId}`;
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`growth-note:${key}`}))`);
    const [done] = await tx
      .select({ payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .where(and(eq(webhookDeliveries.source, NOTE_SOURCE), eq(webhookDeliveries.idempotencyKey, key)))
      .limit(1);
    const earlier = typeof done?.payload.activityId === "string" ? done.payload.activityId : null;
    if (earlier) {
      const [note] = await tx.select({ id: activities.id }).from(activities).where(eq(activities.id, earlier)).limit(1);
      if (note) return { activityId: note.id, created: false };
      // The note was deleted since: this press writes it again.
    }
    const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, input.contactId), isNull(contacts.archivedAt))).limit(1);
    if (!contact) return null;
    const { actor: presser } = await presserOf(tx, input.staffEmail);
    const activityId = await recordActivity(tx, {
      kind: "note",
      subjectType: "contact",
      subjectId: contact.id,
      contactId: contact.id,
      actorUserId: presser,
      title: growthMentionTitle(input.source),
      body: `${input.body}\n\nIn Swift: ${input.itemUrl}`,
      payload: { source: "growth", mentionId: input.mentionId, url: input.itemUrl },
    });
    await writeAudit(tx, { actorUserId: presser, action: "contact.noted_from_growth_mention", entityType: "contact", entityId: contact.id, after: { mentionId: input.mentionId } });
    const payload = { activityId };
    await tx
      .insert(webhookDeliveries)
      .values({ id: newId("whd"), source: NOTE_SOURCE, idempotencyKey: key, payload, status: "processed", processedAt: new Date() })
      .onConflictDoUpdate({ target: [webhookDeliveries.source, webhookDeliveries.idempotencyKey], set: { payload, processedAt: new Date() } });
    return { activityId, created: true };
  });
}
