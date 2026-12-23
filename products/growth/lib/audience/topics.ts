import { asc, eq, isNull, sql } from "drizzle-orm";
import { campaignHolding } from "@/lib/campaigns/campaigns";
import { journeyHolding } from "@/lib/journeys/holding";
import { JOURNEY_COPY } from "@/lib/journeys/words";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { subscriptions, topics, type AudienceRule } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { AUDIENCE_RULES, LIMITS, REFUSE } from "./words";

/**
 * Choosing another audience rule, and archiving a topic, change who is mailed, so they are for a person who can
 * manage it.
 */

export const isRule = (v: unknown): v is AudienceRule => typeof v === "string" && (AUDIENCE_RULES as string[]).includes(v);

const TAKEN = "A topic with that name exists already.";

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) return { error: "Give the topic a name." };
  if (name.length > LIMITS.topicName) return { error: `Keep the name under ${LIMITS.topicName} characters.` };
  return name;
}

function cleanDescription(raw: unknown): string | null | Refused {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length > LIMITS.topicDescription) return { error: `Keep the description under ${LIMITS.topicDescription} characters.` };
  return text || null;
}

export interface TopicRow {
  id: string;
  name: string;
  description: string | null;
  rule: AudienceRule;
  subscribed: number;
  unsubscribed: number;
  createdAt: Date;
  archivedAt: Date | null;
}

export async function listTopics(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<TopicRow[]> {
  const counts = await dbx
    .select({
      topicId: subscriptions.topicId,
      subscribed: sql<number>`count(*) FILTER (WHERE ${subscriptions.state} = 'subscribed')::int`,
      unsubscribed: sql<number>`count(*) FILTER (WHERE ${subscriptions.state} = 'unsubscribed')::int`,
    })
    .from(subscriptions)
    .groupBy(subscriptions.topicId);
  const byTopic = new Map(counts.map((c) => [c.topicId, c]));
  const rows = await dbx
    .select()
    .from(topics)
    .where(opts.archived ? undefined : isNull(topics.archivedAt))
    .orderBy(sql`${topics.archivedAt} IS NOT NULL`, asc(topics.name));
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    description: t.description,
    rule: t.audienceRule,
    subscribed: byTopic.get(t.id)?.subscribed ?? 0,
    unsubscribed: byTopic.get(t.id)?.unsubscribed ?? 0,
    createdAt: t.createdAt,
    archivedAt: t.archivedAt,
  }));
}

/** A rule other than the default is a manager's choice. */
export async function createTopic(
  db: Db,
  by: User,
  input: { name: unknown; description?: unknown; rule?: unknown },
): Promise<Refused | { id: string; name: string; rule: AudienceRule }> {
  const name = cleanName(input.name);
  if (typeof name !== "string") return name;
  const description = cleanDescription(input.description);
  if (description && typeof description !== "string") return description;
  const rule = input.rule === undefined || input.rule === "" ? "subscribed" : input.rule;
  if (!isRule(rule)) return { error: 'rule must be "subscribed", "customers" or "not_unsubscribed".' };
  if (rule !== "subscribed" && !canManage(by)) return { error: REFUSE.rule };
  try {
    return await db.transaction(async (tx) => {
      const id = newId("top");
      await tx.insert(topics).values({ id, name, description, audienceRule: rule });
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "topic.created", targetType: "topic", targetId: id, meta: { rule } });
      return { id, name, rule };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: TAKEN };
    throw err;
  }
}

export async function updateTopic(
  db: Db,
  by: User,
  id: string,
  input: { name?: unknown; description?: unknown; rule?: unknown },
): Promise<Refused | { id: string; changed: boolean }> {
  const patch: Partial<typeof topics.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (typeof name !== "string") return name;
    patch.name = name;
  }
  if (input.description !== undefined) {
    const description = cleanDescription(input.description);
    if (description && typeof description !== "string") return description;
    patch.description = description as string | null;
  }
  if (input.rule !== undefined) {
    if (!isRule(input.rule)) return { error: 'rule must be "subscribed", "customers" or "not_unsubscribed".' };
    patch.audienceRule = input.rule;
  }
  try {
    return await db.transaction(async (tx) => {
      const [topic] = await tx.select().from(topics).where(eq(topics.id, id)).for("update").limit(1);
      if (!topic) return { error: "No topic has that id: list_topics, or the Topics page, names them." };
      if (topic.archivedAt) return { error: `${topic.name} is archived and cannot be changed.` };
      if (patch.audienceRule !== undefined && patch.audienceRule !== topic.audienceRule && !canManage(by)) return { error: REFUSE.rule };
      // Read again as each message goes, so it does not change under a campaign that is not done.
      if (patch.audienceRule !== undefined && patch.audienceRule !== topic.audienceRule) {
        const holding = await campaignHolding(tx, { topicId: id });
        if (holding) return { error: REFUSE.topicInUse(holding.name) };
        // A live journey goes on sending on it for months: who it reaches does not change under it.
        const journey = await journeyHolding(tx, { topicId: id }, "rule");
        if (journey) return { error: JOURNEY_COPY.topicHeld(journey.name, topic.name) };
      }
      const changes = Object.entries(patch).filter(([k, v]) => topic[k as keyof typeof topic] !== v);
      if (changes.length === 0) return { id, changed: false };
      await tx.update(topics).set({ ...Object.fromEntries(changes), updatedAt: new Date() }).where(eq(topics.id, id));
      await writeAudit(tx, {
        actor: { type: "user", id: by.id },
        action: "topic.updated",
        targetType: "topic",
        targetId: id,
        meta: patch.audienceRule !== undefined && patch.audienceRule !== topic.audienceRule ? { rule: patch.audienceRule } : {},
      });
      return { id, changed: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: TAKEN };
    throw err;
  }
}

/** No mail goes out on it and its consent record stays. Refused while a campaign that is not done goes out on it. */
export async function archiveTopic(db: Db, by: User, id: string): Promise<Refused | { id: string; archived: boolean }> {
  if (!canManage(by)) return { error: REFUSE.archiveTopic };
  return db.transaction(async (tx) => {
    const [topic] = await tx.select().from(topics).where(eq(topics.id, id)).for("update").limit(1);
    if (!topic) return { error: "No topic has that id: list_topics, or the Topics page, names them." };
    if (topic.archivedAt) return { id, archived: false };
    const holding = await campaignHolding(tx, { topicId: id });
    if (holding) return { error: REFUSE.topicInUse(holding.name) };
    const journey = await journeyHolding(tx, { topicId: id }, "archive");
    if (journey) return { error: JOURNEY_COPY.topicArchiveHeld(journey.name, topic.name) };
    await tx.update(topics).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(topics.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "topic.archived", targetType: "topic", targetId: id });
    return { id, archived: true };
  });
}

/** Its subscribers as they were. Refused while a topic in use has its name. */
export async function restoreTopic(db: Db, by: User, id: string): Promise<Refused | { id: string; restored: boolean }> {
  if (!canManage(by)) return { error: REFUSE.restoreTopic };
  try {
    return await db.transaction(async (tx) => {
      const [topic] = await tx.select().from(topics).where(eq(topics.id, id)).for("update").limit(1);
      if (!topic) return { error: "No topic has that id: list_topics, or the Topics page, names them." };
      if (!topic.archivedAt) return { id, restored: false };
      await tx.update(topics).set({ archivedAt: null, updatedAt: new Date() }).where(eq(topics.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "topic.restored", targetType: "topic", targetId: id });
      return { id, restored: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: REFUSE.restoreTaken };
    throw err;
  }
}
