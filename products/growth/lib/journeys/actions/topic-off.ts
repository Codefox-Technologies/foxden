import { and, eq, inArray } from "drizzle-orm";
import { recordConsent } from "@/lib/audience/consent";
import { journeyVersions, subscriptions, topics } from "@/lib/db/schema";
import type { TopicOffStep } from "../definition";
import { andList } from "../words";
import type { ActionModule } from "./index";

/**
 * Never a subscribe, never the do-not-mail list. A member may record the person's consent again if they ask, as it
 * was not their own unsubscribe (source `journey`). On the journey's own topic, the next move ends their pass.
 */
export const topicOffAction: ActionModule<TopicOffStep> = {
  async run(tx, e, step, ctx) {
    const on = await tx
      .select({ topicId: subscriptions.topicId })
      .from(subscriptions)
      .where(and(eq(subscriptions.contactId, e.contactId), inArray(subscriptions.topicId, step.topic_ids), inArray(subscriptions.state, ["subscribed", "pending"])));
    if (!on.length) return { outcome: "unchanged" };
    const [version] = await tx.select({ number: journeyVersions.number }).from(journeyVersions).where(eq(journeyVersions.id, e.versionId)).limit(1);
    const named = await tx.select({ id: topics.id, name: topics.name }).from(topics).where(inArray(topics.id, step.topic_ids));
    const wording = `Take off ${andList(step.topic_ids.map((id) => named.find((t) => t.id === id)?.name ?? "a topic"))}`;
    const recorded = await recordConsent(
      tx,
      on.map((s) => ({
        contactId: e.contactId,
        topicId: s.topicId,
        kind: "unsubscribed" as const,
        basis: "consent" as const,
        source: "journey" as const,
        evidence: { journey_id: ctx.journey.id, journey: ctx.journey.name, version: version?.number ?? null, step_id: step.id, step: step.label, wording },
      })),
    );
    return { outcome: recorded.length ? "done" : "unchanged" };
  },
};
