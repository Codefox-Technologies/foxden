import { eq } from "drizzle-orm";
import { companyName } from "@/lib/company/name";
import { contacts, destinationPosts, destinations, journeyVersions } from "@/lib/db/schema";
import { queuePost } from "@/lib/destinations/posts";
import { HEAD } from "@/lib/brand/head";
import type { WebhookStep } from "../definition";
import { WEBHOOK_EVENT, webhookData } from "../webhook-body";
import type { ActionModule } from "./index";

/**
 * The person goes on at once, never waiting on the receiving system; the journeys' minute settles the step run from
 * its post. A destination turned off, removed, or not a webhook takes nothing: skipped `destination_off`.
 */
export const webhookAction: ActionModule<WebhookStep> = {
  async run(tx, e, step, ctx) {
    if (!step.destination_id) return { outcome: "skipped", detail: "destination_off" };
    const [dest] = await tx.select({ kind: destinations.kind }).from(destinations).where(eq(destinations.id, step.destination_id)).limit(1);
    if (!dest || dest.kind !== "webhook") return { outcome: "skipped", detail: "destination_off" };
    const [c] = await tx.select().from(contacts).where(eq(contacts.id, e.contactId)).limit(1);
    if (!c) return { outcome: "skipped", detail: "contact_gone" };
    const [version] = await tx.select({ number: journeyVersions.number }).from(journeyVersions).where(eq(journeyVersions.id, e.versionId)).limit(1);
    const data = webhookData(step, { id: ctx.journey.id, name: ctx.journey.name, version: version?.number ?? 1 }, {
      id: c.id,
      email: c.email,
      firstName: c.firstName,
      lastName: c.lastName,
      company: c.company,
      tags: c.tags,
      fennecContactId: c.fennecContactId,
      attributes: c.attributes,
    });
    const queued = await queuePost(
      tx,
      {
        destinationId: step.destination_id,
        source: "journey",
        eventType: WEBHOOK_EVENT,
        // The journey's and the step's names, never the person's.
        summary: `"${step.label}" in ${ctx.journey.name}`.slice(0, 120),
        message: { lines: [`${ctx.journey.name}: someone reached "${step.label}"`], footer: `${HEAD.name} for ${await companyName(tx)}`, data },
      },
      ctx.now,
    );
    if ("skipped" in queued) return { outcome: "skipped", detail: "destination_off" };
    await tx.update(destinationPosts).set({ journeyId: ctx.journey.id, stepId: step.id, enrolmentId: e.id, contactId: e.contactId }).where(eq(destinationPosts.id, queued.postId));
    return { outcome: "queued" };
  },
};
