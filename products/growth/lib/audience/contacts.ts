import { and, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { utcStart } from "@/lib/db/utc";
import { forgetRecipient } from "@/lib/campaigns/erase";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import { clampLimit, enumParam, textParam } from "@codefox/shared/list/params.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import { FENNEC_OWNED, isMirrored, refuseManaged } from "@/lib/fennec/owned";
import { managedInFennecCount } from "@/lib/fennec/words";
import { fennecPeer } from "@/lib/config/env";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { adPermissions, contacts, importProblems, subscriptions, visitObjections, type ConsentBasis, type ContactSource, type SuppressionReason } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { emitGrowthEvent } from "@/lib/outgoing-events/emit";
import { forgetAddressPosts } from "@/lib/outgoing-events/people";
import { liveTopic, recordConsent, sourceOf } from "./consent";
import { segmentScope } from "./rules/scope";
import { bandAtOrAbove, scoreOf } from "./rules/fields";
import { checkTags, cleanTag } from "./tags";
import { escapeLike, isEmail, normalizeEmail } from "./email";
import { liveSuppressions, suppressAddresses } from "./suppressions";
import { CONTACT_SOURCES, LIMITS, REFUSE } from "./words";
import { keepErasedNoes } from "./erased-noes";
import { retryOnDeadlock } from "@/lib/db/deadlock";
import { keepNoesOnNewContacts } from "./erased-noes";
import { codeOf } from "@/lib/languages/codes";
import { LANGUAGES_REFUSE } from "@/lib/languages/words";

/** Erasing one is for a person who can manage Growth. */

export type ContactRow = typeof contacts.$inferSelect;

/** Absent is "leave as it is"; null or "" clears. */
export interface ContactInput {
  email?: string;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  /** The whole set, replacing what it had. */
  tags?: readonly string[];
  /** Merged into what it had: a key set to null (or "") is removed. */
  attributes?: Readonly<Record<string, string | null>>;
  /** Kept as its two letters; null or "" clears it, so they get the company's default. Never guessed. */
  language?: string | null;
}

const NOT_FOUND = "No contact has that id: list_contacts, or the Contacts page, finds them.";

export { checkTags, cleanTag };

/** Mailchimp's `"VIP","Customer"` and a plain `VIP, Customer` alike. */
export function splitTags(cell: string): string[] {
  return [...new Set(cell.split(/[,;]/).map((t) => cleanTag(t.replace(/^\s*"|"\s*$/g, ""))).filter(Boolean))];
}

const text = (v: string | null | undefined, max: number, what: string): string | null | Refused => {
  if (v === undefined || v === null) return null;
  const t = v.trim();
  if (t.length > max) return { error: `Keep the ${what} under ${max} characters.` };
  return t || null;
};

function checkInput(input: ContactInput, current?: ContactRow): Refused | Partial<typeof contacts.$inferInsert> {
  const out: Partial<typeof contacts.$inferInsert> = {};
  if (input.email !== undefined) {
    if (!isEmail(input.email)) return { error: "Enter an email address, like name@example.com." };
    out.email = input.email.trim();
    out.normalizedEmail = normalizeEmail(input.email);
  }
  for (const [key, max, what] of [
    ["firstName", LIMITS.name, "first name"],
    ["lastName", LIMITS.name, "last name"],
    ["company", LIMITS.company, "company"],
  ] as const) {
    if (input[key] === undefined) continue;
    const v = text(input[key], max, what);
    if (v !== null && typeof v !== "string") return v;
    out[key] = v;
  }
  if (input.tags !== undefined) {
    const tags = checkTags(input.tags);
    if (!Array.isArray(tags)) return tags;
    out.tags = tags;
  }
  if (input.attributes !== undefined) {
    const merged: Record<string, string> = { ...(current?.attributes ?? {}) };
    for (const [rawKey, rawValue] of Object.entries(input.attributes)) {
      const key = rawKey.trim();
      if (!key) continue;
      if (key.length > LIMITS.attributeKey) return { error: `Keep each attribute's name under ${LIMITS.attributeKey} characters.` };
      const value = typeof rawValue === "string" ? rawValue.trim() : "";
      if (value.length > LIMITS.attributeValue) return { error: `Keep each attribute's value under ${LIMITS.attributeValue} characters.` };
      if (value) merged[key] = value;
      else delete merged[key];
    }
    if (Object.keys(merged).length > LIMITS.attributes) return { error: `A contact holds at most ${LIMITS.attributes} attributes.` };
    out.attributes = merged;
  }
  if (input.language !== undefined) {
    const said = input.language?.trim() ?? "";
    const code = said ? codeOf(said) : null;
    if (said && !code) return { error: LANGUAGES_REFUSE.unknown(said) };
    out.language = code;
  }
  return out;
}

export async function createContact(
  db: Db,
  by: User,
  input: ContactInput & { subscribe?: { topicId: string; basis?: ConsentBasis; note?: string | null } | null },
  via: Via,
): Promise<Refused | { id: string; subscribed: boolean }> {
  if (input.email === undefined || !input.email.trim()) return { error: "Enter an email address, like name@example.com." };
  const values = checkInput(input);
  if ("error" in values) return values;
  const subscribe = input.subscribe ?? null;
  if (subscribe) {
    const topic = await liveTopic(db, subscribe.topicId);
    if ("error" in topic) return topic;
    if (subscribe.basis && subscribe.basis !== "consent" && subscribe.basis !== "customer") {
      return { error: 'basis must be "consent" (they asked) or "customer" (an existing customer).' };
    }
    if ((subscribe.note?.trim().length ?? 0) > LIMITS.note) return { error: `Keep the note under ${LIMITS.note} characters.` };
  }
  try {
    return await db.transaction(async (tx) => {
      const id = newId("con");
      const byTool = madeByTool(by, via);
      await tx.insert(contacts).values({ ...values, id, email: values.email!, normalizedEmail: values.normalizedEmail!, source: "added", changedByTool: byTool, madeByTool: byTool });
      // An erased person's noes, kept at the address, come back with it.
      await keepNoesOnNewContacts(tx, [{ id, email: values.normalizedEmail! }]);
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "contact.created", targetType: "contact", targetId: id });
      await emitGrowthEvent(tx, "growth.contact.created", { ref: `con:${id}`, contact: { id, email: values.normalizedEmail!, fennecId: null }, subject: {}, data: { via: via === "tool" ? "tool" : "screen" }, by: by.id });
      let subscribed = false;
      if (subscribe) {
        const note = subscribe.note?.trim();
        const done = await recordConsent(tx, [
          {
            contactId: id,
            topicId: subscribe.topicId,
            kind: "subscribed",
            basis: subscribe.basis ?? "consent",
            source: sourceOf(by),
            evidence: note ? { wording: note } : {},
            actorId: by.id,
            byTool,
          },
        ]);
        subscribed = done.length > 0;
        if (subscribed) {
          await writeAudit(tx, {
            actor: { type: "user", id: by.id },
            action: "subscription.subscribed",
            targetType: "topic",
            targetId: subscribe.topicId,
            meta: { count: 1, basis: subscribe.basis ?? "consent" },
          });
        }
      }
      return { id, subscribed };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const [existing] = await db.select({ id: contacts.id }).from(contacts).where(eq(contacts.normalizedEmail, normalizeEmail(input.email))).limit(1);
      return { error: `That address is a contact already${existing ? ` (${existing.id})` : ""}.` };
    }
    throw err;
  }
}

/**
 * `changed` is false when nothing differed. A contact mirrored from Fennec keeps the name, address and company Fennec
 * gives it.
 */
export async function updateContact(db: Db, by: User, id: string, input: ContactInput, via: Via): Promise<Refused | { id: string; changed: boolean }> {
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx.select().from(contacts).where(eq(contacts.id, id)).for("update").limit(1);
      if (!current) return { error: NOT_FOUND };
      const values = checkInput(input, current);
      if ("error" in values) return values;
      if (isMirrored(current) && FENNEC_OWNED.some((k) => k in values && JSON.stringify(values[k] ?? null) !== JSON.stringify(current[k] ?? null))) {
        return refuseManaged(current);
      }
      const changes = Object.fromEntries(
        Object.entries(values).filter(([k, v]) => JSON.stringify(current[k as keyof ContactRow]) !== JSON.stringify(v)),
      );
      if (Object.keys(changes).length === 0) return { id, changed: false };
      // What an ad audience sends (the address, a name, their language) keeps a mark of its own: a tool's write sets it, a
      // person's clears it.
      const details = ["email", "firstName", "lastName", "language"].some((k) => k in changes) ? { detailsByToolAt: madeByTool(by, via) ? new Date() : null } : {};
      await tx.update(contacts).set({ ...changes, ...details, changedByTool: madeByTool(by, via), updatedAt: new Date() }).where(eq(contacts.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "contact.updated", targetType: "contact", targetId: id });
      return { id, changed: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: "Another contact has that address already." };
    throw err;
  }
}

function bulkIds(raw: readonly string[]): string[] | Refused {
  const ids = [...new Set(raw.map((id) => id.trim()).filter(Boolean))];
  if (ids.length === 0) return { error: "Pick at least one contact." };
  if (ids.length > LIMITS.bulk) return { error: `At most ${LIMITS.bulk} contacts at once.` };
  return ids;
}

/**
 * A contact mirrored from Fennec is archived and brought back in Fennec: such contacts among the picked are left and
 * counted; when every picked contact is one, it is refused.
 */
export async function archiveContacts(
  db: Db,
  by: User,
  rawIds: readonly string[],
  opts: { restore?: boolean; via: Via },
): Promise<Refused | { changed: number; managedInFennec: number; note: string | null }> {
  const ids = bulkIds(rawIds);
  if (!Array.isArray(ids)) return ids;
  const mirrored = await db
    .select({ id: contacts.id, fennecContactId: contacts.fennecContactId, fennecRecord: contacts.fennecRecord })
    .from(contacts)
    .where(and(inArray(contacts.id, ids), eq(contacts.managedBy, "fennec")));
  const fennec = fennecPeer()?.origin ?? null;
  if (mirrored.length === 1 && ids.length === 1) return refuseManaged(mirrored[0]!);
  if (mirrored.length > 0 && mirrored.length === ids.length) return { error: managedInFennecCount(mirrored.length, ids.length, fennec) };
  const skip = new Set(mirrored.map((m) => m.id));
  const own = ids.filter((id) => !skip.has(id));
  return db.transaction(async (tx) => {
    const done = await tx
      .update(contacts)
      .set({
        archivedAt: opts.restore ? null : new Date(),
        changedByTool: madeByTool(by, opts.via),
        // A restore makes them mailable again: whose it was, for a "goes quiet" journey.
        ...(opts.restore ? { mailableByToolAt: madeByTool(by, opts.via) ? new Date() : null } : {}),
        updatedAt: new Date(),
      })
      .where(and(inArray(contacts.id, own), eq(contacts.managedBy, "growth"), opts.restore ? isNotNull(contacts.archivedAt) : isNull(contacts.archivedAt)))
      .returning({ id: contacts.id, normalizedEmail: contacts.normalizedEmail });
    if (!opts.restore && done.length) {
      // Their words are no longer quoted: what already carries them (a scheduled post) is taken down too.
      const { contactReach } = await import("@/lib/feedback/withdrawn");
      for (const c of done) await contactReach(tx, c, new Date(), "archive");
    }
    if (done.length > 0) {
      await writeAudit(tx, {
        actor: { type: "user", id: by.id },
        action: opts.restore ? "contact.restored" : "contact.archived",
        targetType: "contact",
        targetId: done.length === 1 ? done[0]!.id : undefined,
        meta: { count: done.length },
      });
    }
    return { changed: done.length, managedInFennec: mirrored.length, note: mirrored.length ? managedInFennecCount(mirrored.length, ids.length, fennec) : null };
  });
}

export async function tagContacts(
  db: Db,
  by: User,
  rawIds: readonly string[],
  rawTags: readonly string[],
  opts: { untag?: boolean; via: Via },
): Promise<Refused | { changed: number; tags: string[] }> {
  const ids = bulkIds(rawIds);
  if (!Array.isArray(ids)) return ids;
  const tags = checkTags(rawTags);
  if (!Array.isArray(tags)) return tags;
  if (tags.length === 0) return { error: "Name at least one tag." };
  return db.transaction(async (tx) => {
    const { changed, full } = await tagContactsTx(tx, ids, tags, { untag: opts.untag, changedByTool: madeByTool(by, opts.via) });
    if (full.length > 0) throw new TagsFull();
    const done = changed.map((id) => ({ id }));
    if (done.length > 0) {
      await writeAudit(tx, {
        actor: { type: "user", id: by.id },
        action: opts.untag ? "contact.untagged" : "contact.tagged",
        targetType: "contact",
        targetId: done.length === 1 ? done[0]!.id : undefined,
        meta: { count: done.length },
      });
    }
    return { changed: done.length, tags };
  }).catch((err) => {
    if (err instanceof TagsFull) return { error: `A contact holds at most ${LIMITS.tags} tags: take some off first.` };
    throw err;
  });
}

class TagsFull extends Error {}

/**
 * A contact the tags would take past the most it holds is left as it is and named in `full`. `changedByTool` is
 * written only when given: a journey's change is neither a tool's nor a person's.
 */
export async function tagContactsTx(tx: Tx, ids: readonly string[], tags: readonly string[], opts: { untag?: boolean; changedByTool?: boolean } = {}): Promise<{ changed: string[]; full: string[] }> {
  if (!ids.length || !tags.length) return { changed: [], full: [] };
  const list = sql`ARRAY[${sql.join(tags.map((t) => sql`${t}`), sql`, `)}]::text[]`;
  const union = sql`ARRAY(SELECT t FROM (SELECT DISTINCT t FROM unnest(${contacts.tags} || ${list}) t) d ORDER BY t COLLATE "C")`;
  const done = await tx
    .update(contacts)
    .set({
      tags: opts.untag ? sql`ARRAY(SELECT t FROM unnest(${contacts.tags}) t WHERE t <> ALL(${list}))` : union,
      ...(opts.changedByTool === undefined ? {} : { changedByTool: opts.changedByTool }),
      updatedAt: new Date(),
    })
    .where(and(inArray(contacts.id, [...ids]), opts.untag ? sql`${contacts.tags} && ${list}` : sql`NOT ${contacts.tags} @> ${list} AND cardinality(${union}) <= ${LIMITS.tags}`))
    .returning({ id: contacts.id });
  const changed = done.map((d) => d.id);
  if (opts.untag) return { changed, full: [] };
  const left = ids.filter((id) => !changed.includes(id));
  const full = left.length
    ? (await tx.select({ id: contacts.id }).from(contacts).where(and(inArray(contacts.id, left), sql`NOT ${contacts.tags} @> ${list}`))).map((r) => r.id)
    : [];
  return { changed, full };
}

/**
 * If the address unsubscribed (or bounced, or complained), it stays on the do-not-mail list, so a later import cannot
 * make it mailable again.
 */
export async function eraseContact(db: Db, by: User, id: string): Promise<Refused | { erased: boolean; keptOnDoNotMail: SuppressionReason | null }> {
  if (!canManage(by)) return { error: REFUSE.erase };
  // Postgres may break a deadlock by aborting it: a manager's erase is never the one that fails for it.
  const done = await retryOnDeadlock(() => db.transaction(async (tx) => {
    const [contact] = await tx.select().from(contacts).where(eq(contacts.id, id)).for("update").limit(1);
    if (!contact) return { erased: false as const, keptOnDoNotMail: null };
    // A contact Fennec manages is erased in Fennec. Once Fennec no longer has it, a person may erase what Growth holds
    // about them here.
    if (isMirrored(contact) && !contact.fennecGoneAt) return refuseManaged(contact);
    const { kept, releases } = await eraseRow(tx, contact, { type: "user", id: by.id }, contact.fennecGoneAt ? { fennec: "gone" } : {});
    return { erased: true as const, keptOnDoNotMail: kept, releases };
  }));
  if ("error" in done || !done.erased) return done;
  // A release of theirs still out in Corsac is voided now; the row already keeps nothing of them.
  if (done.releases.length) await (await import("@/lib/studio/corsac/releases")).voidErased(db, done.releases);
  return { erased: true, keptOnDoNotMail: done.keptOnDoNotMail };
}

/**
 * In the caller's transaction, on the contact's locked row. The address is kept on the do-not-mail list where it must
 * be; the rest goes with the row (ON DELETE CASCADE). Answers why the address stays listed.
 */
export async function eraseRow(tx: Tx, contact: ContactRow, actor: Actor, meta: Record<string, string> = {}): Promise<{ kept: SuppressionReason | null; releases: Array<{ id: string; documentId: string | null }> }> {
  const { id, normalizedEmail: email } = contact;
  let kept = (await liveSuppressions(tx, [email])).get(email) ?? null;
  if (!kept) {
    const [left] = await tx
      .select({ topicId: subscriptions.topicId })
      .from(subscriptions)
      .where(and(eq(subscriptions.contactId, id), eq(subscriptions.state, "unsubscribed")))
      .limit(1);
    if (left) {
      await suppressAddresses(tx, [{ normalizedEmail: email, reason: "unsubscribed", source: "erase", by: actor.type === "user" ? actor.id : null }]);
      kept = "unsubscribed";
    }
  }
  await tx.delete(importProblems).where(eq(importProblems.normalizedEmail, email));
  await (await import("@/lib/delivery/reports/log")).eraseDeliveryTraces(tx, email);
  // A campaign's rows stay as counts, without the address; one still waiting is not sent.
  await forgetRecipient(tx, id);
  // Their own noes stay at their address, keyed, never the address: a later import or sign-up of it is not sent to the
  // ad platforms nor joined again.
  const [adsNo] = await tx.select({ id: adPermissions.contactId }).from(adPermissions).where(and(eq(adPermissions.contactId, id), eq(adPermissions.answer, "no"))).limit(1);
  const [stopped] = await tx.select({ id: visitObjections.contactId }).from(visitObjections).where(eq(visitObjections.contactId, id)).limit(1);
  await keepErasedNoes(tx, email, { adsNo: !!adsNo, joinsStopped: !!stopped });
  // Their salted key stays, so no referrer invites them by email again. A post still waiting that names them with
  // others is not sent.
  await (await import("@/lib/feedback/posts")).dropPostsNaming(tx, contact);
  // Their words come down first: once the testimonials are gone nothing could find them again.
  const { eraseReach } = await import("@/lib/feedback/withdrawn");
  await eraseReach(tx, contact, new Date());
  // A release of theirs still out keeps nothing of them from now; it is voided once the erase commits.
  const releases = await (await import("@/lib/studio/corsac/releases")).forgetReleases(tx, contact);
  await (await import("@/lib/scoring/people")).beforeErase(tx, id);
  await (await import("@/lib/outbound/erase")).forgetOutreach(tx, contact);
  await (await import("@/lib/reports/erase")).forgetInReports(tx, contact, actor);
  // The consent record and the subscriptions go with it (ON DELETE CASCADE).
  await tx.delete(contacts).where(eq(contacts.id, id));
  await tx.execute(sql`DELETE FROM inbox_notices WHERE group_key = ${`contact:${id}:fennec_gone`}`);
  // After the row went: its id only.
  await forgetAddressPosts(tx, email);
  await emitGrowthEvent(tx, "growth.contact.erased", { ref: `era:${id}`, contact: { id, email: null }, subject: {}, data: {}, by: actor.type === "user" ? actor.id : null });
  await writeAudit(tx, { actor, action: "contact.erased", targetType: "contact", targetId: id, meta: { kept: kept !== null, ...meta } });
  return { kept, releases };
}

/** One contact, with its do-not-mail state, or null. */
export async function getContact(dbx: DbOrTx, id: string) {
  const [contact] = await dbx.select().from(contacts).where(eq(contacts.id, id)).limit(1);
  if (!contact) return null;
  const suppression = (await liveSuppressions(dbx, [contact.normalizedEmail])).get(contact.normalizedEmail) ?? null;
  return { ...contact, suppression };
}

export const CONTACT_SORTS = ["newest", "oldest", "updated", "email", "score"] as const;
export type ContactSort = (typeof CONTACT_SORTS)[number];
export const TOPIC_STATES = ["subscribed", "unsubscribed", "pending", "none"] as const;
export type TopicStateFilter = (typeof TOPIC_STATES)[number];

export interface ContactFilter {
  q?: string;
  /** With `since`, in it since that day (YYYY-MM-DD, UTC). */
  topic?: { topicId: string; state: TopicStateFilter; since?: string };
  tag?: string;
  source?: ContactSource;
  /** false: only those not on it. */
  doNotMail?: boolean;
  /** YYYY-MM-DD, UTC. */
  addedFrom?: string;
  addedTo?: string;
  archived?: boolean;
  /**
   * The segment decides who is in it (a frozen one keeps a contact it held after the contact was archived), so
   * `archived` then narrows it to its archived contacts only when true.
   */
  segment?: string;
  form?: string;
  origin?: ContactOrigin;
  ads?: ContactAds;
  /** No score is 0. */
  score?: { from?: number; to?: number };
  scoreBand?: string;
}

export const CONTACT_ADS = ["yes", "no", "not_asked"] as const;
export type ContactAds = (typeof CONTACT_ADS)[number];

export const CONTACT_ORIGINS = ["growth", "fennec"] as const;
export type ContactOrigin = (typeof CONTACT_ORIGINS)[number];

export type ResolvedFilter = ContactFilter & { scope?: SQL };

export async function resolveFilter(dbx: DbOrTx, filter: ContactFilter): Promise<ResolvedFilter | Refused> {
  if (!filter.segment) return filter;
  const scope = await segmentScope(dbx, filter.segment);
  if ("error" in scope) return scope;
  return { ...filter, scope: scope.where };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: string | undefined): string | undefined => (v && DAY.test(v) && !Number.isNaN(Date.parse(v)) ? v : undefined);
const points = (v: string | undefined): number | undefined => (v && /^-?\d{1,6}$/.test(v.trim()) ? Number(v.trim()) : undefined);
function scoreRange(raw: string | undefined): { from?: number; to?: number } | undefined {
  const [a, b] = raw?.split("..") ?? [];
  const from = points(a);
  const to = points(b ?? a);
  return from === undefined && to === undefined ? undefined : { ...(from !== undefined ? { from } : {}), ...(to !== undefined ? { to } : {}) };
}

export function filterFromParams(params: Record<string, string | string[] | undefined>): { filter: ContactFilter; sort: ContactSort } {
  const topic = textParam(params.topic)?.split(":");
  const since = day(textParam(params.since));
  const added = textParam(params.added)?.split("..") ?? [];
  const dnm = textParam(params.dnm);
  return {
    filter: {
      q: textParam(params.q)?.trim() || undefined,
      topic:
        topic && topic.length === 2 && topic[0] && (TOPIC_STATES as readonly string[]).includes(topic[1]!)
          ? { topicId: topic[0], state: topic[1] as TopicStateFilter, ...(since ? { since } : {}) }
          : undefined,
      tag: textParam(params.tag),
      source: enumParam(params.source, CONTACT_SOURCES),
      doNotMail: dnm === "yes" ? true : dnm === "no" ? false : undefined,
      addedFrom: day(added[0]),
      addedTo: day(added[1] ?? added[0]),
      archived: textParam(params.archived) === "yes",
      segment: textParam(params.segment)?.trim() || undefined,
      form: textParam(params.form)?.trim() || undefined,
      origin: enumParam(params.origin, CONTACT_ORIGINS),
      ads: enumParam(params.ads, CONTACT_ADS),
      score: scoreRange(textParam(params.score)),
      scoreBand: textParam(params.band)?.match(/^sth_[A-Za-z0-9]{16}$/)?.[0],
    },
    sort: enumParam(params.sort, CONTACT_SORTS, "newest"),
  };
}

export function paramsOfFilter(filter: ContactFilter, sort: ContactSort): Record<string, string | undefined> {
  return {
    q: filter.q,
    topic: filter.topic ? `${filter.topic.topicId}:${filter.topic.state}` : undefined,
    since: filter.topic?.since,
    tag: filter.tag,
    source: filter.source,
    dnm: filter.doNotMail === undefined ? undefined : filter.doNotMail ? "yes" : "no",
    added: filter.addedFrom || filter.addedTo ? `${filter.addedFrom ?? ""}..${filter.addedTo ?? ""}` : undefined,
    archived: filter.archived ? "yes" : undefined,
    segment: filter.segment,
    form: filter.form,
    origin: filter.origin,
    ads: filter.ads,
    score: filter.score ? `${filter.score.from ?? ""}..${filter.score.to ?? ""}` : undefined,
    band: filter.scoreBand,
    sort: sort === "newest" ? undefined : sort,
  };
}

/** A segment in it must have been read first (`resolveFilter`). */
export function filterWhere(f: ResolvedFilter): SQL {
  const w: SQL[] = [];
  if (f.segment) {
    if (!f.scope) throw new Error("A filter that names a segment is read with resolveFilter first.");
    w.push(f.scope);
    if (f.archived) w.push(sql`c.archived_at IS NOT NULL`);
  } else {
    w.push(f.archived ? sql`c.archived_at IS NOT NULL` : sql`c.archived_at IS NULL`);
  }
  if (f.q) w.push(sql`c.search_text LIKE ${`%${escapeLike(f.q.toLowerCase())}%`}`);
  if (f.topic) {
    const since = f.topic.since ? sql` AND s.since >= ${utcStart(f.topic.since)}` : sql``;
    w.push(
      f.topic.state === "none"
        ? sql`NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.contact_id = c.id AND s.topic_id = ${f.topic.topicId})`
        : sql`EXISTS (SELECT 1 FROM subscriptions s WHERE s.contact_id = c.id AND s.topic_id = ${f.topic.topicId} AND s.state = ${f.topic.state}${since})`,
    );
  }
  if (f.tag) w.push(sql`c.tags @> ARRAY[${f.tag}]::text[]`);
  if (f.source) w.push(sql`c.source = ${f.source}`);
  if (f.doNotMail !== undefined) {
    const on = sql`EXISTS (SELECT 1 FROM suppressions x WHERE x.normalized_email = c.normalized_email AND x.removed_at IS NULL)`;
    w.push(f.doNotMail ? on : sql`NOT ${on}`);
  }
  if (f.addedFrom) w.push(sql`c.created_at >= ${utcStart(f.addedFrom)}`);
  if (f.addedTo) w.push(sql`c.created_at < ${utcStart(f.addedTo, 1)}`);
  if (f.form) w.push(sql`EXISTS (SELECT 1 FROM form_signups fs WHERE fs.contact_id = c.id AND fs.form_id = ${f.form} AND fs.state = 'confirmed')`);
  if (f.origin) w.push(sql`c.managed_by = ${f.origin}`);
  if (f.ads) w.push(f.ads === "not_asked" ? sql`NOT EXISTS (SELECT 1 FROM ad_permissions ap WHERE ap.contact_id = c.id)` : sql`EXISTS (SELECT 1 FROM ad_permissions ap WHERE ap.contact_id = c.id AND ap.answer = ${f.ads})`);
  if (f.score?.from !== undefined) w.push(sql`${scoreOf("main")} >= ${f.score.from}`);
  if (f.score?.to !== undefined) w.push(sql`${scoreOf("main")} <= ${f.score.to}`);
  if (f.scoreBand) w.push(bandAtOrAbove(f.scoreBand));
  return sql.join(w, sql` AND `);
}

const SORT: Record<ContactSort, { col: SQL; desc: boolean; byId?: true; numeric?: true }> = {
  newest: { col: sql`c.created_at`, desc: true },
  oldest: { col: sql`c.created_at`, desc: false },
  updated: { col: sql`c.updated_at`, desc: true },
  // The address is unique, so the row's id alone is its position: the cursor names the row, never its address.
  email: { col: sql`c.normalized_email`, desc: false, byId: true },
  // No score is 0.
  score: { col: sql`coalesce(cs.value, 0)`, desc: true, numeric: true },
};

export interface ListedContact {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  tags: string[];
  source: ContactSource;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  suppression: SuppressionReason | null;
  topics: string[];
  origin: ContactOrigin;
  /** Null for no score. */
  score: number | null;
  scoreBand: string | null;
}

export const CONTACT_PAGE = 50;

export interface ContactPageInput {
  filter: ResolvedFilter;
  sort?: ContactSort;
  after?: string | null;
  before?: string | null;
  limit?: number;
}

/** Keyset on the sort and the id, never OFFSET, one row more than the page to know whether another follows. */
export function contactPageSql(input: ContactPageInput): SQL | Refused {
  const sort = SORT[input.sort ?? "newest"];
  const limit = clampLimit(input.limit, { fallback: CONTACT_PAGE, max: 500 });
  const backwards = Boolean(input.before);
  const cursor = decodeCursor(input.before ?? input.after ?? null);
  if (cursor === "invalid") return { error: "That cursor is not one this list gave: start again without it." };
  const where: SQL[] = [filterWhere(input.filter)];
  const ahead = sort.desc !== backwards ? sql`<` : sql`>`;
  if (cursor) {
    where.push(
      sort.byId
        ? sql`c.normalized_email ${ahead} (SELECT normalized_email FROM contacts WHERE id = ${cursor.id})`
        : sort.numeric
          ?
            sql`(${sort.col}, c.id) ${ahead} ((SELECT coalesce(max(cs2.value), 0) FROM contact_scores cs2 WHERE cs2.contact_id = ${cursor.id} AND cs2.score_key = 'main'), ${cursor.id})`
          : sql`(${sort.col}, c.id) ${ahead} (${cursor.k}::timestamptz, ${cursor.id})`,
    );
  }
  const dir = sort.desc !== backwards ? sql`DESC` : sql`ASC`;
  const order = sort.byId ? sql`${sort.col} ${dir}` : sql`${sort.col} ${dir}, c.id ${dir}`;
  return sql`
    SELECT c.id, c.email, c.first_name, c.last_name, c.company, c.tags, c.source, c.managed_by, c.created_at, c.updated_at, c.archived_at,
      to_char(${sort.byId || sort.numeric ? sql`c.created_at` : sort.col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS k,
      sup.reason AS suppression, cs.value::text AS score, cs.band AS score_band,
      ARRAY(SELECT s.topic_id FROM subscriptions s WHERE s.contact_id = c.id AND s.state = 'subscribed' ORDER BY s.topic_id) AS topics
    FROM contacts c
    LEFT JOIN suppressions sup ON sup.normalized_email = c.normalized_email AND sup.removed_at IS NULL
    LEFT JOIN contact_scores cs ON cs.contact_id = c.id AND cs.score_key = 'main'
    WHERE ${sql.join(where, sql` AND `)}
    ORDER BY ${order}
    LIMIT ${limit + 1}`;
}

export async function listContacts(
  dbx: DbOrTx,
  input: ContactPageInput & { count?: boolean },
): Promise<Refused | { rows: ListedContact[]; next: string | null; prev: string | null; total: number | null }> {
  const filter = await resolveFilter(dbx, input.filter);
  if ("error" in filter) return filter;
  input = { ...input, filter };
  const query = contactPageSql(input);
  if ("error" in query) return query;
  const sort = SORT[input.sort ?? "newest"];
  const limit = clampLimit(input.limit, { fallback: CONTACT_PAGE, max: 500 });
  const raw = input.before ?? input.after ?? null;
  const backwards = Boolean(input.before);
  const rows = (await dbx.execute(query)) as unknown as Array<Record<string, unknown>>;

  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  if (backwards) page.reverse();
  const at = (r: Record<string, unknown> | undefined) => (r ? encodeCursor({ k: sort.byId ? null : (r.k as string), id: r.id as string }) : null);
  const next = backwards ? (raw ? at(page.at(-1)) : null) : more ? at(page.at(-1)) : null;
  const prev = backwards ? (more ? at(page[0]) : null) : raw ? at(page[0]) : null;

  let total: number | null = null;
  if (input.count !== false) {
    const [c] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM contacts c WHERE ${filterWhere(input.filter)}`)) as unknown as Array<{ n: number }>;
    total = c?.n ?? 0;
  }
  return {
    rows: page.map((r) => ({
      id: r.id as string,
      email: r.email as string,
      firstName: (r.first_name as string | null) ?? null,
      lastName: (r.last_name as string | null) ?? null,
      company: (r.company as string | null) ?? null,
      tags: (r.tags as string[]) ?? [],
      source: r.source as ContactSource,
      createdAt: new Date(r.created_at as string),
      updatedAt: new Date(r.updated_at as string),
      archivedAt: r.archived_at ? new Date(r.archived_at as string) : null,
      suppression: (r.suppression as SuppressionReason | null) ?? null,
      topics: (r.topics as string[]) ?? [],
      origin: (r.managed_by as ContactOrigin) ?? "growth",
      score: r.score == null ? null : Math.round(Number(r.score)),
      scoreBand: (r.score_band as string | null) ?? null,
    })),
    next,
    prev,
    total,
  };
}

export async function tagsInUse(dbx: DbOrTx, limit = 100): Promise<Array<{ tag: string; contacts: number }>> {
  const rows = (await dbx.execute(sql`
    SELECT t AS tag, count(*)::int AS n FROM contacts c, unnest(c.tags) t
    WHERE c.archived_at IS NULL GROUP BY t ORDER BY n DESC, t LIMIT ${limit}`)) as unknown as Array<{ tag: string; n: number }>;
  return rows.map((r) => ({ tag: r.tag, contacts: r.n }));
}

export function contactName(c: { firstName: string | null; lastName: string | null; email: string }): string {
  return [c.firstName, c.lastName].filter(Boolean).join(" ") || c.email;
}
