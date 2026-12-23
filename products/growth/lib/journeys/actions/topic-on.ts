import { and, eq, inArray, isNull } from "drizzle-orm";
import { recordConsent } from "@/lib/audience/consent";
import { contacts, journeyVersions, subscriptions, suppressions, topics } from "@/lib/db/schema";
import type { TopicOnStep } from "../definition";
import { CUSTOMER_RULES, topicsOffOnly } from "../topics-rule";
import { andList } from "../words";
import type { ActionModule } from "./index";

/**
 * A subscribe recorded with basis `customer` and the journey as its source, only for a person with no record on the
 * topic. A person's own no is always honoured: never on a topic they left (`left_topic`), never anyone on the
 * do-not-mail list (`do_not_mail`), and nothing while the company keeps journeys to taking people off topics
 * (`topics_off_only`).
 */
export const topicOnAction: ActionModule<TopicOnStep> = {
  async run(tx, e, step, ctx) {
    if (await topicsOffOnly(tx)) return { outcome: "skipped", detail: "topics_off_only" };
    const [c] = await tx.select({ normalizedEmail: contacts.normalizedEmail, archivedAt: contacts.archivedAt }).from(contacts).where(eq(contacts.id, e.contactId)).limit(1);
    if (!c || c.archivedAt) return { outcome: "skipped", detail: "contact_gone" };
    const [listed] = await tx.select({ email: suppressions.normalizedEmail }).from(suppressions).where(and(eq(suppressions.normalizedEmail, c.normalizedEmail), isNull(suppressions.removedAt))).limit(1);
    if (listed) return { outcome: "skipped", detail: "do_not_mail" };
    const had = await tx.select({ topicId: subscriptions.topicId, state: subscriptions.state }).from(subscriptions).where(and(eq(subscriptions.contactId, e.contactId), inArray(subscriptions.topicId, step.topic_ids)));
    // Only topics whose rule mails a customer: a topic only for people who asked would hold them unmailed.
    const live = (await tx.select({ id: topics.id, name: topics.name, rule: topics.audienceRule }).from(topics).where(and(inArray(topics.id, step.topic_ids), isNull(topics.archivedAt)))).filter((t) =>
      CUSTOMER_RULES.includes(t.rule),
    );
    if (!live.length) return { outcome: "skipped", detail: "topic_asked_only" };
    const fresh = live.filter((t) => !had.some((h) => h.topicId === t.id));
    if (!fresh.length) return had.some((h) => h.state === "unsubscribed") && !had.some((h) => h.state !== "unsubscribed") ? { outcome: "skipped", detail: "left_topic" } : { outcome: "unchanged" };
    const [version] = await tx.select({ number: journeyVersions.number }).from(journeyVersions).where(eq(journeyVersions.id, e.versionId)).limit(1);
    const wording = `Put on ${andList(step.topic_ids.map((id) => live.find((t) => t.id === id)?.name ?? "a topic"))} as an existing customer`;
    const recorded = await recordConsent(
      tx,
      fresh.map((t) => ({
        contactId: e.contactId,
        topicId: t.id,
        kind: "subscribed" as const,
        basis: "customer" as const,
        source: "journey" as const,
        // Only while they still have no record on it: a no recorded in the meantime stands.
        onlyIfNew: true,
        evidence: { journey_id: ctx.journey.id, journey: ctx.journey.name, version: version?.number ?? null, step_id: step.id, step: step.label, wording },
      })),
    );
    return { outcome: recorded.length ? "done" : "unchanged" };
  },
};
