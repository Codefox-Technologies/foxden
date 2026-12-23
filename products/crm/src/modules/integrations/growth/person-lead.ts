import { sql } from "drizzle-orm";
import type { GrowthLeadResponse, GrowthPersonLeadRequest } from "@codefox/shared/contracts/growth-fennec.ts";
import { env } from "@/config/env";
import type { Db } from "@/db/client";
import { recordActivity, writeAudit } from "@/modules/activities/service";
import { createInboundLead } from "@/modules/leads/service";
import { defaultPipeline } from "@/modules/pipelines/service";
import { presserOf } from "./mention";
import { unsubscribeForGrowthIn } from "./service";

/**
 * The address alone says who they are. A contact with it is the same person, and only their blanks are
 * filled. Somebody who has a lead already keeps it, and the presser's line becomes a note on them. An
 * address on Growth's do-not-mail list arrives unsubscribed, in the same transaction, so no email of
 * Fennec's slips in between.
 */
export async function leadFromGrowthPerson(db: Db, input: GrowthPersonLeadRequest): Promise<GrowthLeadResponse> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`growth-person:${input.email}`}))`);
    const pipeline = await defaultPipeline(tx);
    if (!pipeline) throw new Error("This instance has no pipeline: run npm run db:bootstrap on its server to set one up.");
    const { actor, owner } = await presserOf(tx, input.staffEmail);
    const links = [`${input.arrived}.`, `In Swift: ${input.personUrl}`];
    const payload = { source: "growth", personId: input.personId, url: input.personUrl };
    const made = await createInboundLead(tx, {
      firstName: input.firstName,
      lastName: input.lastName ?? undefined,
      email: input.email,
      companyName: input.company ?? undefined,
      brandId: pipeline.brandId,
      source: "manual",
      sourceDetail: "growth-contact",
      message: [...(input.note ? [input.note] : []), ...links].join("\n\n"),
      ownerId: owner,
      actorUserId: actor,
      keepExistingLead: true,
      attributeHistory: true,
    });
    if (input.doNotMail) await unsubscribeForGrowthIn(tx, { contactId: made.contactId, reason: input.doNotMail.reason, at: input.doNotMail.at });
    if (!made.createdLead && input.note) {
      await recordActivity(tx, {
        kind: "note",
        subjectType: "contact",
        subjectId: made.contactId,
        contactId: made.contactId,
        actorUserId: actor,
        title: "Note from Swift",
        body: [input.note, ...links].join("\n\n"),
        payload: { ...payload, leadId: made.leadId },
      });
    }
    await writeAudit(tx, {
      actorUserId: actor,
      action: "lead.from_growth_contact",
      entityType: "lead",
      entityId: made.leadId,
      after: { personId: input.personId, created: made.createdLead, doNotMail: input.doNotMail?.reason ?? null },
    });
    return { leadId: made.leadId, contactId: made.contactId, url: `${env().APP_ORIGIN.replace(/\/+$/, "")}/leads/${made.leadId}`, created: made.createdLead };
  });
}
