import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import {
  consentEvents,
  contacts,
  subscriptions,
  topics,
  users,
  type ConsentBasis,
  type ConsentKind,
  type ConsentSource,
  type SubscriptionState,
  type SuppressionReason,
} from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { consentChanged } from "@/lib/outgoing-events/people";
import { LIMITS, type NotMailable } from "./words";

/**
 * `recordConsent` is the only writer of `consent_events` and `subscriptions`: it locks the contacts, appends an event
 * for each change of state and moves the derived row in the same transaction, so the state is always a replay of the
 * events in `seq` order. `mailableFor` is the rule every sender reads: a live suppression wins over everything.
 */

export interface ConsentChange {
  contactId: string;
  topicId: string;
  kind: ConsentKind;
  basis: ConsentBasis;
  source: ConsentSource;
  /** The wording shown, where, the import it came from. */
  evidence?: Record<string, string | number | boolean | null>;
  actorId?: string | null;
  /** Only while the contact has no state on the topic: an import never subscribes again someone who left. */
  onlyIfNew?: boolean;
  /**
   * A live journey holds whoever a tool's change brings in for a person. Left out (a reader's own act, a sign-up,
   * Fennec), the contact's latest change stays as it was.
   */
  byTool?: boolean;
  /** The preferences page's "Unsubscribe from everything" made it. */
  allTopics?: boolean;
}

export const stateOf = (kind: ConsentKind): SubscriptionState => (kind === "confirmed" ? "subscribed" : kind);

/** Changes run in the order given; one that leaves the state (and its basis) as it is records nothing. */
export async function recordConsent(tx: Tx, changes: readonly ConsentChange[]): Promise<ConsentChange[]> {
  if (changes.length === 0) return [];
  const ids = [...new Set(changes.map((c) => c.contactId))].sort();
  // One writer at a time per contact: the events' order of record is then the order their states were derived in.
  const present = await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, ids)).orderBy(asc(contacts.id)).for("no key update");
  const live = new Set(present.map((r) => r.id));
  const current = new Map<string, { state: SubscriptionState; basis: ConsentBasis }>();
  for (const row of await tx.select().from(subscriptions).where(inArray(subscriptions.contactId, [...live]))) {
    current.set(`${row.contactId}|${row.topicId}`, { state: row.state, basis: row.basis });
  }

  const recorded: ConsentChange[] = [];
  const events: Array<typeof consentEvents.$inferInsert> = [];
  const last = new Map<string, { id: string; change: ConsentChange }>();
  for (const change of changes) {
    if (!live.has(change.contactId)) continue;
    const key = `${change.contactId}|${change.topicId}`;
    const now = current.get(key);
    if (change.onlyIfNew && now) continue;
    const state = stateOf(change.kind);
    if (now && now.state === state && now.basis === change.basis) continue;
    const id = newId("cev");
    events.push({
      id,
      contactId: change.contactId,
      topicId: change.topicId,
      kind: change.kind,
      basis: change.basis,
      source: change.source,
      evidence: change.evidence ?? {},
      actorId: change.actorId ?? null,
      byTool: change.byTool === true,
    });
    current.set(key, { state, basis: change.basis });
    last.set(key, { id, change });
    recorded.push(change);
  }
  if (events.length === 0) return [];

  // For a subscribe, also who last made them mailable again (a "goes quiet" journey reads it).
  for (const byTool of [true, false]) {
    const ids = [...new Set(recorded.filter((c) => c.byTool === byTool).map((c) => c.contactId))];
    if (ids.length) await tx.update(contacts).set({ changedByTool: byTool }).where(inArray(contacts.id, ids));
    const joined = [...new Set(recorded.filter((c) => c.byTool === byTool && stateOf(c.kind) === "subscribed").map((c) => c.contactId))];
    if (joined.length) await tx.update(contacts).set({ mailableByToolAt: byTool ? sql`now()` : null }).where(inArray(contacts.id, joined));
  }
  const written = await tx.insert(consentEvents).values(events).returning({ id: consentEvents.id, at: consentEvents.at });
  const at = new Map(written.map((w) => [w.id, w.at]));
  await consentChanged(
    tx,
    events.map((e, i) => ({ id: e.id!, contactId: e.contactId, topicId: e.topicId, kind: e.kind, basis: e.basis, source: e.source, allTopics: recorded[i]!.allTopics })),
  );
  await tx
    .insert(subscriptions)
    .values(
      [...last.values()].map(({ id, change }) => ({
        contactId: change.contactId,
        topicId: change.topicId,
        state: stateOf(change.kind),
        basis: change.basis,
        eventId: id,
        since: at.get(id)!,
      })),
    )
    .onConflictDoUpdate({
      target: [subscriptions.contactId, subscriptions.topicId],
      set: { state: sql`excluded.state`, basis: sql`excluded.basis`, eventId: sql`excluded.event_id`, since: sql`excluded.since` },
    });
  return recorded;
}

export const sourceOf = (by: Pick<User, "kind">): ConsentSource => (by.kind === "agent" ? "agent" : "member");

export async function liveTopic(dbx: DbOrTx, topicId: string): Promise<{ id: string; name: string } | Refused> {
  const [topic] = await dbx.select({ id: topics.id, name: topics.name, archivedAt: topics.archivedAt }).from(topics).where(eq(topics.id, topicId)).limit(1);
  if (!topic) return { error: "No topic has that id: list_topics, or the Topics page, names them." };
  if (topic.archivedAt) return { error: `${topic.name} is archived: nobody can subscribe to it or leave it now.` };
  return { id: topic.id, name: topic.name };
}

/**
 * A reader who unsubscribed themselves is not subscribed again by anyone else, and a contact waiting to confirm is
 * subscribed by their own click, not by a person.
 */
export function leftAloneNote(left: { theirOwn: number; confirming: number }): string | null {
  const parts: string[] = [];
  const n = (k: number) => (k === 1 ? "1 contact" : `${k.toLocaleString("en-GB")} contacts`);
  const one = (k: number, singular: string, plural: string) => (k === 1 ? singular : plural);
  if (left.theirOwn) {
    parts.push(`${n(left.theirOwn)} unsubscribed themselves and ${one(left.theirOwn, "was", "were")} left as they were: only they can come back, from an email's own links or a sign-up form and its confirmation.`);
  }
  if (left.confirming) {
    parts.push(`${n(left.confirming)} ${one(left.confirming, "is", "are")} waiting to confirm a sign-up by email and ${one(left.confirming, "was", "were")} left as they were: their own click on the link subscribes them.`);
  }
  return parts.length ? parts.join(" ") : null;
}

/**
 * `note` is how they agreed, kept as the event's wording. A subscribe never undoes what the contact chose: one whose
 * latest event is their own unsubscribe is left as they are, and so is one waiting to confirm a sign-up. Both are
 * counted in `left`.
 */
export async function changeSubscriptions(
  db: Db,
  by: User,
  input: { contactIds: readonly string[]; topicId: string; to: "subscribed" | "unsubscribed"; basis?: ConsentBasis; note?: string | null; via: Via },
): Promise<Refused | { changed: number; unchanged: number; missing: string[]; left: { theirOwn: number; confirming: number }; note: string | null }> {
  const ids = [...new Set(input.contactIds.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return { error: "Pick at least one contact." };
  if (ids.length > LIMITS.bulk) return { error: `At most ${LIMITS.bulk} contacts at once.` };
  const basis: ConsentBasis = input.to === "unsubscribed" ? "consent" : (input.basis ?? "consent");
  if (basis !== "consent" && basis !== "customer") return { error: 'basis must be "consent" (they asked) or "customer" (an existing customer).' };
  const note = input.note?.trim() || null;
  if (note && note.length > LIMITS.note) return { error: `Keep the note under ${LIMITS.note} characters.` };
  const topic = await liveTopic(db, input.topicId);
  if ("error" in topic) return topic;
  const evidence: Record<string, string> = note ? { wording: note } : {};
  return db.transaction(async (tx) => {
    // Locked as recordConsent locks them, so a reader's unsubscribe cannot land between the look below and the change.
    const found = new Set(
      (await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, ids)).orderBy(asc(contacts.id)).for("no key update")).map((r) => r.id),
    );
    const left = { theirOwn: 0, confirming: 0 };
    const keep = new Set<string>();
    if (input.to === "subscribed" && found.size) {
      const held = (await tx.execute(sql`
        SELECT s.contact_id, s.state FROM subscriptions s JOIN consent_events e ON e.id = s.event_id
        WHERE s.topic_id = ${topic.id} AND s.contact_id IN ${[...found]}
          AND (s.state = 'pending' OR (s.state = 'unsubscribed' AND e.source = 'contact'))`)) as unknown as Array<{ contact_id: string; state: SubscriptionState }>;
      for (const h of held) {
        keep.add(h.contact_id);
        if (h.state === "pending") left.confirming++;
        else left.theirOwn++;
      }
    }
    const recorded = await recordConsent(
      tx,
      ids
        .filter((id) => found.has(id) && !keep.has(id))
        .map((contactId) => ({
          contactId,
          topicId: topic.id,
          kind: input.to,
          basis,
          source: sourceOf(by),
          evidence,
          actorId: by.id,
          byTool: madeByTool(by, input.via),
        })),
    );
    if (recorded.length > 0) {
      await writeAudit(tx, {
        actor: { type: "user", id: by.id },
        action: input.to === "subscribed" ? "subscription.subscribed" : "subscription.unsubscribed",
        targetType: "topic",
        targetId: topic.id,
        meta: { count: recorded.length, ...(input.to === "subscribed" ? { basis } : {}) },
      });
    }
    return { changed: recorded.length, unchanged: found.size - keep.size - recorded.length, missing: ids.filter((id) => !found.has(id)), left, note: leftAloneNote(left) };
  });
}

export interface ConsentEntry {
  id: string;
  at: Date;
  topicId: string;
  topic: string;
  kind: ConsentKind;
  basis: ConsentBasis;
  source: ConsentSource;
  evidence: Record<string, string | number | boolean | null>;
  by: { name: string; agent: boolean } | null;
}

export async function consentHistory(dbx: DbOrTx, contactId: string): Promise<ConsentEntry[]> {
  const rows = await dbx
    .select({
      id: consentEvents.id,
      at: consentEvents.at,
      topicId: consentEvents.topicId,
      topic: topics.name,
      kind: consentEvents.kind,
      basis: consentEvents.basis,
      source: consentEvents.source,
      evidence: consentEvents.evidence,
      actorName: users.name,
      actorKind: users.kind,
    })
    .from(consentEvents)
    .innerJoin(topics, eq(topics.id, consentEvents.topicId))
    .leftJoin(users, eq(users.id, consentEvents.actorId))
    .where(eq(consentEvents.contactId, contactId))
    .orderBy(sql`${consentEvents.seq} DESC`);
  return rows.map((r) => ({
    id: r.id,
    at: r.at,
    topicId: r.topicId,
    topic: r.topic,
    kind: r.kind,
    basis: r.basis,
    source: r.source,
    evidence: r.evidence,
    by: r.actorName ? { name: r.actorName, agent: r.actorKind === "agent" } : null,
  }));
}

export interface Mailability {
  mailable: boolean;
  why: NotMailable | null;
  /** Null when the address is not on the list. */
  suppression: SuppressionReason | null;
}

/** NULL when it may be mailed. It reads the aliases `c`, `t`, `s` and `sup`, which `MAILABILITY_JOINS` brings in. */
export const WHY_NOT_MAILABLE: SQL = sql`CASE
  WHEN t.archived_at IS NOT NULL THEN 'topic_archived'
  WHEN c.archived_at IS NOT NULL THEN 'archived'
  WHEN sup.normalized_email IS NOT NULL THEN 'suppressed'
  WHEN s.state = 'unsubscribed' THEN 'unsubscribed'
  WHEN s.state = 'pending' THEN 'pending'
  WHEN s.state = 'subscribed' AND (s.basis = 'consent' OR t.audience_rule = 'not_unsubscribed' OR (t.audience_rule = 'customers' AND s.basis = 'customer')) THEN NULL
  WHEN s.state = 'subscribed' THEN 'basis'
  WHEN t.audience_rule = 'not_unsubscribed' THEN NULL
  ELSE 'not_subscribed'
END`;

export const MAILABILITY_JOINS = (topicId: string): SQL => sql`
  JOIN topics t ON t.id = ${topicId}
  LEFT JOIN subscriptions s ON s.contact_id = c.id AND s.topic_id = t.id
  LEFT JOIN suppressions sup ON sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL`;

/**
 * A suppressed address is never mailable, on any topic, whatever its subscriptions say. A contact or topic that does
 * not exist is absent from the answer.
 */
export async function mailableFor(dbx: DbOrTx, topicId: string, contactIds: readonly string[]): Promise<Map<string, Mailability>> {
  const out = new Map<string, Mailability>();
  if (contactIds.length === 0) return out;
  const rows = (await dbx.execute(sql`
    SELECT c.id, sup.reason AS suppression, ${WHY_NOT_MAILABLE} AS why
    FROM contacts c ${MAILABILITY_JOINS(topicId)}
    WHERE c.id IN ${[...contactIds]}`)) as unknown as Array<{ id: string; suppression: SuppressionReason | null; why: NotMailable | null }>;
  for (const r of rows) out.set(r.id, { mailable: r.why === null, why: r.why, suppression: r.suppression });
  return out;
}

export async function topicStates(dbx: DbOrTx, contactId: string) {
  const live = await dbx.select().from(topics).where(isNull(topics.archivedAt)).orderBy(asc(topics.name));
  const subs = await dbx
    .select({ topicId: subscriptions.topicId, state: subscriptions.state, basis: subscriptions.basis, since: subscriptions.since, source: consentEvents.source })
    .from(subscriptions)
    .innerJoin(consentEvents, eq(consentEvents.id, subscriptions.eventId))
    .where(and(eq(subscriptions.contactId, contactId)));
  const byTopic = new Map(subs.map((s) => [s.topicId, s]));
  const mail = await Promise.all(live.map(async (t) => [t.id, (await mailableFor(dbx, t.id, [contactId])).get(contactId)] as const));
  const mailable = new Map(mail);
  return live.map((t) => {
    const sub = byTopic.get(t.id);
    return {
      topicId: t.id,
      topic: t.name,
      rule: t.audienceRule,
      state: (sub?.state ?? "none") as SubscriptionState | "none",
      basis: sub?.basis ?? null,
      since: sub?.since ?? null,
      /** Their own unsubscribe, or a sign-up waiting for their click: nobody else subscribes them. */
      theirs: sub ? (sub.state === "unsubscribed" && sub.source === "contact") || sub.state === "pending" : false,
      mailable: mailable.get(t.id) ?? { mailable: false, why: "not_subscribed" as NotMailable, suppression: null },
    };
  });
}
