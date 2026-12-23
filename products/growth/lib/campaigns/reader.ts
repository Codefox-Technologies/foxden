import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { recordConsent, type ConsentChange } from "@/lib/audience/consent";
import { suppressAddresses, takeOffList } from "@/lib/audience/suppressions";
import { companyName } from "@/lib/company/name";
import type { Db, Tx } from "@/lib/db/client";
import { contacts, subscriptions, suppressions, topics, type SubscriptionState, type SuppressionReason } from "@/lib/db/schema";
import { nudgeFennec } from "@/lib/fennec/report";
import { companyBrand } from "@/lib/settings/workspace";
import { preferencesPath, readPreferencesToken, readUnsubscribeToken, type PreferencesParts, type UnsubscribeParts } from "./tokens";

/**
 * No session: the token is the only credential, and it names only what its holder already knows. Every change goes
 * through `recordConsent` with source `contact` and the campaign as its evidence. Leaving is idempotent. Coming back
 * is the holder's own choice; it lifts an unsubscribe on the do-not-mail list, never a bounce, a complaint or an
 * entry a person made.
 */

export const READER_LIMITS = { perIp: { max: 30, windowMs: 60_000 }, perToken: { max: 10, windowMs: 60_000 }, views: { max: 120, windowMs: 60_000 } } as const;

export function readerMayView(ip: string): boolean {
  return rateLimitInfo("growth-reader-view", ip, READER_LIMITS.views).ok;
}

export function readerMayAct(ip: string, token: string): boolean {
  const byIp = rateLimitInfo("growth-reader-ip", ip, READER_LIMITS.perIp);
  const byToken = rateLimitInfo("growth-reader-token", token, READER_LIMITS.perToken);
  return byIp.ok && byToken.ok;
}

export const endingOn = (name: string): string => (/[.!?]$/.test(name) ? name : `${name}.`);

export const READER_COPY = {
  tooMany: { title: "Too many tries", body: "This page was opened many times from here in the last minute. Wait a minute, then open the link again." },
  badLink: { title: "This link does not work" },
  gone: { title: "You are not on the list", body: (company: string) => `Nothing more will be sent to you: ${company} no longer holds your address.` },
  again: "Nothing was changed. Press Subscribe again once more to come back.",
} as const;

export interface ReaderCompany {
  name: string;
  logoUrl: string | null;
  /** The company's colour as Foxden Admin holds it (`#rrggbb`), or null: the page wears the content green then. */
  accent: string | null;
}

export async function readerCompany(db: Db): Promise<ReaderCompany> {
  const [brand, name] = await Promise.all([companyBrand(), companyName(db)]);
  return { name, logoUrl: brand?.logoUrl && /^https:\/\//i.test(brand.logoUrl) ? brand.logoUrl : null, accent: brand?.accent && /^#[0-9a-f]{6}$/i.test(brand.accent) ? brand.accent : null };
}

export interface UnsubscribeView {
  company: ReaderCompany;
  /** Null once the contact was erased: nothing is held about the address any more. */
  email: string | null;
  topic: { id: string; name: string };
  state: SubscriptionState | "none";
  doNotMail: SuppressionReason | null;
  preferences: string;
}

/** What the unsubscribe page shows for a token, or null when the token is not one this server signed. */
export async function readUnsubscribe(db: Db, token: string): Promise<UnsubscribeView | null> {
  const parts = readUnsubscribeToken(token);
  if (!parts) return null;
  return viewOf(db, parts);
}

async function viewOf(db: Db, parts: UnsubscribeParts): Promise<UnsubscribeView | null> {
  const [topic] = await db.select({ id: topics.id, name: topics.name }).from(topics).where(eq(topics.id, parts.topicId)).limit(1);
  if (!topic) return null;
  const [contact] = await db.select({ email: contacts.email, normalizedEmail: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, parts.contactId)).limit(1);
  const [sub] = contact ? await db.select({ state: subscriptions.state }).from(subscriptions).where(and(eq(subscriptions.contactId, parts.contactId), eq(subscriptions.topicId, topic.id))).limit(1) : [];
  const [sup] = contact
    ? await db.select({ reason: suppressions.reason }).from(suppressions).where(and(eq(suppressions.normalizedEmail, contact.normalizedEmail), isNull(suppressions.removedAt))).limit(1)
    : [];
  return {
    company: await readerCompany(db),
    email: contact?.email ?? null,
    topic,
    state: sub?.state ?? "none",
    doNotMail: sup?.reason ?? null,
    preferences: preferencesPath({ contactId: parts.contactId, campaignId: parts.campaignId }),
  };
}

export type ReaderOutcome = "done" | "invalid";

/**
 * Answers `invalid` only for a token this server did not sign; an erased contact, or one already unsubscribed, is
 * `done`.
 */
export async function unsubscribeByToken(db: Db, token: string, via: "page" | "one_click"): Promise<ReaderOutcome> {
  const parts = readUnsubscribeToken(token);
  if (!parts) return "invalid";
  await change(db, parts.contactId, [{ topicId: parts.topicId, kind: "unsubscribed" }], { campaign_id: parts.campaignId, via });
  return "done";
}

export async function resubscribeByToken(db: Db, token: string): Promise<ReaderOutcome> {
  const parts = readUnsubscribeToken(token);
  if (!parts) return "invalid";
  await db.transaction(async (tx) => {
    await recordConsent(tx, [{ contactId: parts.contactId, topicId: parts.topicId, kind: "subscribed", basis: "consent", source: "contact", evidence: { campaign_id: parts.campaignId, via: "resubscribe" } }]);
    await liftUnsubscribe(tx, parts.contactId);
  });
  return "done";
}

async function change(db: Db, contactId: string, to: Array<{ topicId: string; kind: "subscribed" | "unsubscribed" }>, evidence: Record<string, string> & { campaign_id: string }): Promise<void> {
  await db.transaction(async (tx) => {
    const recorded = await recordConsent(
      tx,
      to.map<ConsentChange>((t) => ({ contactId, topicId: t.topicId, kind: t.kind, basis: "consent", source: "contact", evidence })),
    );
    if (recorded.some((r) => r.kind === "unsubscribed")) await leftFrom(tx, evidence.campaign_id, contactId);
  });
}

/**
 * The email a reader left from keeps it: its recipient row says when, which is the campaign's "unsubscribed because of
 * this email". Only a change that was recorded counts (leaving twice is leaving once).
 */
async function leftFrom(tx: Tx, campaignId: string, contactId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE campaign_recipients SET unsubscribed_at = coalesce(unsubscribed_at, now()), updated_at = now()
    WHERE campaign_id = ${campaignId} AND contact_id = ${contactId}`);
}

/** An unsubscribe on the do-not-mail list comes off when its reader subscribes again, here and in Fennec; nothing else does. */
async function liftUnsubscribe(tx: Tx, contactId: string): Promise<void> {
  // The contact before its entry, the order the mirror of Fennec takes them in.
  const [contact] = await tx.select({ email: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, contactId)).for("update").limit(1);
  if (!contact) return;
  const [own] = await tx
    .select({ email: suppressions.normalizedEmail })
    .from(suppressions)
    .where(and(eq(suppressions.normalizedEmail, contact.email), eq(suppressions.reason, "unsubscribed"), isNull(suppressions.removedAt)))
    .for("update")
    .limit(1);
  if (own) await takeOffList(tx, own.email, null);
}

export interface PreferencesView {
  company: ReaderCompany;
  email: string | null;
  topics: Array<{ id: string; name: string; description: string | null; subscribed: boolean }>;
  doNotMail: SuppressionReason | null;
}

export async function readPreferences(db: Db, token: string): Promise<PreferencesView | null> {
  const parts = readPreferencesToken(token);
  if (!parts) return null;
  return preferencesOf(db, parts);
}

async function preferencesOf(db: Db, parts: PreferencesParts): Promise<PreferencesView> {
  const [contact] = await db.select({ email: contacts.email, normalizedEmail: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, parts.contactId)).limit(1);
  if (!contact) return { company: await readerCompany(db), email: null, topics: [], doNotMail: null };
  const [campaignTopic] = (await db.execute(sql`SELECT topic_id FROM campaigns WHERE id = ${parts.campaignId}`)) as unknown as Array<{ topic_id: string | null }>;
  const subs = await db.select({ topicId: subscriptions.topicId, state: subscriptions.state }).from(subscriptions).where(eq(subscriptions.contactId, parts.contactId));
  const ids = [...new Set([...subs.map((s) => s.topicId), ...(campaignTopic?.topic_id ? [campaignTopic.topic_id] : [])])];
  const live = ids.length
    ? await db.select({ id: topics.id, name: topics.name, description: topics.description }).from(topics).where(and(inArray(topics.id, ids), isNull(topics.archivedAt))).orderBy(asc(topics.name))
    : [];
  const state = new Map(subs.map((s) => [s.topicId, s.state]));
  const [sup] = await db.select({ reason: suppressions.reason }).from(suppressions).where(and(eq(suppressions.normalizedEmail, contact.normalizedEmail), isNull(suppressions.removedAt))).limit(1);
  return {
    company: await readerCompany(db),
    email: contact.email,
    topics: live.map((t) => ({ id: t.id, name: t.name, description: t.description, subscribed: state.get(t.id) === "subscribed" })),
    doNotMail: sup?.reason ?? null,
  };
}

/**
 * "Unsubscribe from everything" records an unsubscribe on every live topic there is (one they never had a record on,
 * or were waiting to confirm, included), and puts the address on the do-not-mail list, so no later import or topic
 * reaches it. Turning a topic back on is the holder's choice: it lifts the list's entry, and every other topic stays
 * off. Nobody else subscribes them again, and a Fennec user clearing Fennec's flag lifts only what Fennec set.
 */
export async function savePreferences(db: Db, token: string, input: { on: readonly string[]; everything?: boolean }): Promise<ReaderOutcome> {
  const parts = readPreferencesToken(token);
  if (!parts) return "invalid";
  const view = await preferencesOf(db, parts);
  if (!view.email) return "done";
  const evidence = { campaign_id: parts.campaignId, via: input.everything ? "everything" : "preferences" };
  const on = new Set(input.everything ? [] : input.on);
  const changes = input.everything
    ? (await db.select({ id: topics.id }).from(topics).where(isNull(topics.archivedAt))).map((t) => ({ topicId: t.id, kind: "unsubscribed" as const }))
    : view.topics.filter((t) => t.subscribed !== on.has(t.id)).map((t) => ({ topicId: t.id, kind: on.has(t.id) ? ("subscribed" as const) : ("unsubscribed" as const) }));
  await db.transaction(async (tx) => {
    if (changes.length) {
      const recorded = await recordConsent(
        tx,
        changes.map<ConsentChange>((c) => ({ contactId: parts.contactId, topicId: c.topicId, kind: c.kind, basis: "consent", source: "contact", evidence, ...(input.everything ? { allTopics: true } : {}) })),
      );
      if (recorded.some((r) => r.kind === "unsubscribed")) await leftFrom(tx, parts.campaignId, parts.contactId);
    }
    const [contact] = await tx.select({ normalizedEmail: contacts.normalizedEmail }).from(contacts).where(eq(contacts.id, parts.contactId)).limit(1);
    if (!contact) return;
    if (input.everything) {
      await suppressAddresses(tx, [{ normalizedEmail: contact.normalizedEmail, reason: "unsubscribed", source: "contact" }]);
      await leftFrom(tx, parts.campaignId, parts.contactId);
      // Written back to Fennec after this commits, never waited on here.
      await nudgeFennec(tx, "everything");
    }
    else if (changes.some((c) => c.kind === "subscribed")) await liftUnsubscribe(tx, parts.contactId);
  });
  return "done";
}
