import { and, eq, inArray, ne } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, Tx } from "@/lib/db/client";
import { adAudienceDestinations, adAudiences, type ReleasedAudience } from "@/lib/db/schema";
import type { Via } from "@/lib/outward/hold";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { audienceAccountChoices, getAudience, previewAudience, type AudienceView } from "./audiences";
import { CHANGED_SINCE_LOOKED, fingerprintOf, releasable } from "./fingerprint";
import { letInAtRelease } from "./held";
import { queueSyncs } from "./sync";
import { ASK_WAITS, ASKS_FOR, START_REFUSE } from "./words";

/**
 * Starting an audience, releasing new rules and resuming send people's data out, and what a platform has matched
 * cannot be called back: so a tool's (and a member's) always asks, even with the hold off. Releasing an ask and
 * sending it back are a person's, on the page; pausing is anyone's, never held. Every one carries the fingerprint of
 * what was looked at; a different one is refused with nothing sent. A release keeps a copy of what was released:
 * every sync reads that copy.
 */

export type StartRight = "release" | "ask";

/** The hold switch is not an input: it never matters here. */
export function startRightOf(by: Pick<User, "kind" | "role">, via: Via): StartRight {
  if (by.kind === "agent" || via === "tool") return "ask";
  return canManage(by) ? "release" : "ask";
}

/** Why an audience cannot start (or release its new rules) as it is, or null. */
async function blocker(db: Db, a: AudienceView): Promise<string | null> {
  const dests = a.destinations.filter((d) => d.state !== "removed");
  if (!dests.length) return START_REFUSE.noDestination;
  if (a.segment.archived) return START_REFUSE.segmentArchived(a.segment.name);
  const choices = await audienceAccountChoices(db);
  for (const d of dests) {
    const c = choices.find((x) => x.id === d.accountId);
    if (!c) return `${d.name} is no longer used for audiences: take it away, or use it again on Ad accounts.`;
    if (c.unavailable) return `${d.name} cannot take an audience now: ${c.unavailable}`;
  }
  const story = await previewAudience(db, { segmentId: a.segment.id, kind: a.kind, accountIds: dests.map((d) => d.accountId) });
  if ("error" in story) return story.error;
  if (story.willSend === 0) return START_REFUSE.nobody(a.segment.name);
  return null;
}

const askWhere = (a: AudienceView, people: number) => {
  const dests = a.destinations.filter((d) => d.state !== "removed");
  const to = dests.map((d) => `${d.name}`).join(", ");
  return `${people === 1 ? "1 person's" : `${people.toLocaleString("en-GB")} people's`} ${a.kind === "companies" ? "company names and domains" : "hashed addresses"} to ${to}`;
};

/** A release never changes a paused audience's state: it stays paused, and syncs once a person resumes it. */
async function doRelease(tx: Tx, a: AudienceView, copy: ReleasedAudience, by: User, people: number, now: Date, paused: boolean): Promise<void> {
  await tx
    .update(adAudiences)
    .set({
      state: paused ? "paused" : "live",
      released: copy,
      releasedFingerprint: fingerprintOf(copy),
      releasedBy: by.id,
      releasedAt: now,
      releasedCount: people,
      askedBy: null,
      askedAt: null,
      askNote: null,
      askedFor: null,
      askedFingerprint: null,
      askedByAgent: false,
      sentBackReason: null,
      sentBackBy: null,
      sentBackAt: null,
      guardedAt: null,
      guardedCount: null,
      updatedAt: now,
    })
    .where(eq(adAudiences.id, a.id));
  if (!paused) {
    await tx
      .update(adAudienceDestinations)
      .set({ syncRequestedAt: now })
      .where(and(eq(adAudienceDestinations.audienceId, a.id), inArray(adAudienceDestinations.accountId, copy.accountIds), ne(adAudienceDestinations.state, "removed")));
    await tx
      .update(adAudienceDestinations)
      .set({ state: "pending" })
      .where(and(eq(adAudienceDestinations.audienceId, a.id), inArray(adAudienceDestinations.accountId, copy.accountIds), eq(adAudienceDestinations.state, "paused")));
  }
  const platforms = [...new Set(a.destinations.filter((d) => copy.accountIds.includes(d.accountId)).map((d) => d.platform))];
  await letInAtRelease(tx, a.id, copy, platforms, by.id, now);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_released", targetType: "ad_audience", targetId: a.id, meta: { destinations: copy.accountIds.length, people } });
  // What the person saw is what they let in: the tool's changes matching now are theirs to send.
  if (!paused) await queueSyncs(tx, a.id, copy.accountIds, "release", now);
}

export interface StartInput {
  fingerprint?: unknown;
  note?: unknown;
}

export async function startAudience(db: Db, by: User, id: string, input: StartInput, via: Via, now: Date = new Date()): Promise<Refused | { released: boolean; asked: boolean; sentence: string }> {
  const a = await getAudience(db, id);
  if (!a) return { error: START_REFUSE.removed };
  if (a.state === "removed") return { error: START_REFUSE.removed };
  if (a.ask) return { error: START_REFUSE.waiting };
  const forWhat = a.state === "draft" ? "start" : a.state === "live" && a.differsFromReleased ? "new_rules" : null;
  if (!forWhat) return { error: a.state === "live" ? START_REFUSE.inStep : START_REFUSE.notDraft };
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 1000) || null : null;
  const seen = typeof input.fingerprint === "string" && input.fingerprint ? input.fingerprint : null;
  if (seen && seen !== a.fingerprint) return { error: CHANGED_SINCE_LOOKED };
  const blocked = await blocker(db, a);
  if (blocked) return { error: blocked };
  const right = startRightOf(by, via);
  // A person's start on the page must carry what the page showed; a tool's may (get_ad_audience answers it).
  if (right === "release" && !seen) return { error: CHANGED_SINCE_LOOKED };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adAudiences).where(eq(adAudiences.id, id)).for("update").limit(1);
    const dests = a.destinations.filter((d) => d.state !== "removed").map((d) => d.accountId);
    const copy = await releasable(tx, { segmentId: row!.segmentId, kind: row!.kind, accountIds: dests, sendNames: row!.sendNames }, { lock: true });
    if (!copy || (seen && fingerprintOf(copy) !== seen)) return { error: CHANGED_SINCE_LOOKED };
    const story = await previewAudience(tx, { released: copy, kind: copy.kind, accountIds: copy.accountIds, audienceId: id });
    const people = "error" in story ? 0 : story.willSend;
    if (right === "release") {
      await doRelease(tx, a, copy, by, people, now, row!.state === "paused");
      return { released: true, asked: false, sentence: forWhat === "start" ? "Started: each destination syncs now." : "Released: it follows the new rules from this sync." };
    }
    await tx
      .update(adAudiences)
      .set({ state: forWhat === "start" ? "waiting" : row!.state, askedBy: by.id, askedByAgent: by.kind === "agent", askedAt: now, askNote: note, askedFor: forWhat, askedFingerprint: fingerprintOf(copy), sentBackReason: null, sentBackBy: null, sentBackAt: null, updatedAt: now })
      .where(eq(adAudiences.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_asked", targetType: "ad_audience", targetId: id, meta: { for: forWhat, by_agent: by.kind === "agent" } });
    await tellManagers(tx, { topic: "asks", tone: "accent", title: `${by.name} asks to ${ASKS_FOR[forWhat].toLowerCase()}: ${a.name}`, body: `Asks to send ${askWhere(a, people)}. Nothing leaves until a person releases it.`, href: `/ads/${id}`, groupKey: `ad-audience-ask:${id}` });
    return { released: false, asked: true, sentence: ASK_WAITS };
  });
}

const decider = (by: User): string | null => (by.kind === "agent" || !canManage(by) ? START_REFUSE.decide : null);

/** Exactly what was asked for, if nothing changed since. */
export async function releaseAsk(db: Db, by: User, id: string, fingerprint: unknown, now: Date = new Date()): Promise<Refused | { released: true }> {
  const refused = decider(by);
  if (refused) return { error: refused };
  const a = await getAudience(db, id);
  if (!a?.ask) return { error: START_REFUSE.noAsk };
  if (typeof fingerprint !== "string" || fingerprint !== a.fingerprint || fingerprint !== a.ask.fingerprint) return { error: CHANGED_SINCE_LOOKED };
  if (a.ask.for !== "resume") {
    const blocked = await blocker(db, a);
    if (blocked) return { error: blocked };
  }
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adAudiences).where(eq(adAudiences.id, id)).for("update").limit(1);
    if (!row?.askedAt || row.askedFingerprint !== fingerprint) return { error: CHANGED_SINCE_LOOKED };
    if (row.askedFor === "resume") {
      await resumeNow(tx, a, by, now);
    } else {
      const copy = await releasable(tx, { segmentId: row.segmentId, kind: row.kind, accountIds: a.destinations.filter((d) => d.state !== "removed").map((d) => d.accountId), sendNames: row.sendNames }, { lock: true });
      if (!copy || fingerprintOf(copy) !== fingerprint) return { error: CHANGED_SINCE_LOOKED };
      const story = await previewAudience(tx, { released: copy, kind: copy.kind, accountIds: copy.accountIds, audienceId: id });
      await doRelease(tx, a, copy, by, "error" in story ? 0 : story.willSend, now, row.state === "paused");
    }
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "success", title: `${by.name} released ${a.name}`, body: row.askedFor === "resume" ? "It syncs again." : "It syncs now.", href: `/ads/${id}`, groupKey: `ad-audience-answer:${id}` }, by.id);
    return { released: true as const };
  });
}

export const SEND_BACK_MAX = 1000;

export async function sendBackAsk(db: Db, by: User, id: string, reason: unknown, now: Date = new Date()): Promise<Refused | { sentBack: true }> {
  const refused = decider(by);
  if (refused) return { error: refused };
  const why = typeof reason === "string" ? reason.trim().slice(0, SEND_BACK_MAX) : "";
  if (!why) return { error: START_REFUSE.reason };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adAudiences).where(eq(adAudiences.id, id)).for("update").limit(1);
    if (!row?.askedAt) return { error: START_REFUSE.noAsk };
    await tx
      .update(adAudiences)
      .set({ state: row.state === "waiting" ? "draft" : row.state, askedBy: null, askedAt: null, askNote: null, askedFor: null, askedFingerprint: null, askedByAgent: false, sentBackReason: why, sentBackBy: by.id, sentBackAt: now, updatedAt: now })
      .where(eq(adAudiences.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_sent_back", targetType: "ad_audience", targetId: id, meta: { for: row.askedFor } });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${by.name} sent back ${row.name}`, body: why, href: `/ads/${id}`, groupKey: `ad-audience-answer:${id}` }, by.id);
    return { sentBack: true as const };
  });
}

/**
 * Anyone who can use Growth, a tool too: never held. An open ask to release new rules is withdrawn, so a decision
 * about something else never un-pauses the audience.
 */
export async function pauseAudience(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { paused: boolean }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adAudiences).where(eq(adAudiences.id, id)).for("update").limit(1);
    if (!row || row.archivedAt) return { error: START_REFUSE.removed };
    if (row.state === "paused") return { paused: false };
    if (row.state !== "live") return { error: START_REFUSE.notLive };
    const withdraw = row.askedAt !== null && row.askedFor === "new_rules";
    const withdrawn = withdraw
      ? { askedBy: null, askedAt: null, askNote: null, askedFor: null, askedFingerprint: null, askedByAgent: false, sentBackReason: START_REFUSE.pausedWithdrew, sentBackBy: by.id, sentBackAt: now }
      : {};
    await tx.update(adAudiences).set({ state: "paused", updatedAt: now, ...withdrawn }).where(eq(adAudiences.id, id));
    if (withdraw) {
      await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${by.name} paused ${row.name}: your ask was withdrawn`, body: START_REFUSE.pausedWithdrew, href: `/ads/${id}`, groupKey: `ad-audience-answer:${id}` }, by.id);
    }
    await tx.update(adAudienceDestinations).set({ state: "paused" }).where(and(eq(adAudienceDestinations.audienceId, id), ne(adAudienceDestinations.state, "removed")));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_paused", targetType: "ad_audience", targetId: id });
    return { paused: true };
  });
}

/**
 * Bound to the size they were shown: the guard pauses again only at ten times that. It stays paused until a person
 * resumes it. Never through a tool: a tenfold audience is a person's to accept.
 */
export async function acceptGuardedSize(db: Db, by: User, id: string, counted: unknown, now: Date = new Date()): Promise<Refused | { accepted: number }> {
  const refused = decider(by);
  if (refused) return { error: refused };
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(adAudiences).where(eq(adAudiences.id, id)).for("update").limit(1);
    if (!row || row.archivedAt || row.state === "removed") return { error: START_REFUSE.removed };
    if (row.state !== "paused" || !row.guardedAt || row.guardedCount === null) return { error: START_REFUSE.notGuarded };
    if (Number(counted) !== row.guardedCount) return { error: CHANGED_SINCE_LOOKED };
    await tx.update(adAudiences).set({ releasedCount: row.guardedCount, guardedAt: null, guardedCount: null, updatedAt: now }).where(eq(adAudiences.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_size_accepted", targetType: "ad_audience", targetId: id, meta: { people: row.guardedCount, released: row.releasedCount ?? 0 } });
    return { accepted: row.guardedCount };
  });
}

async function resumeNow(tx: Tx, a: AudienceView, by: User, now: Date): Promise<void> {
  await tx.update(adAudiences).set({ state: "live", askedBy: null, askedAt: null, askNote: null, askedFor: null, askedFingerprint: null, askedByAgent: false, updatedAt: now }).where(eq(adAudiences.id, a.id));
  const ids = a.released?.copy.accountIds ?? [];
  if (ids.length) await tx.update(adAudienceDestinations).set({ state: "pending", syncRequestedAt: now }).where(and(eq(adAudienceDestinations.audienceId, a.id), inArray(adAudienceDestinations.accountId, ids), ne(adAudienceDestinations.state, "removed")));
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_resumed", targetType: "ad_audience", targetId: a.id });
  await queueSyncs(tx, a.id, ids, "asked", now);
}

/** A person who can manage Growth on its page; through a tool (or a member) an ask. */
export async function resumeAudience(db: Db, by: User, id: string, input: { note?: unknown; fingerprint?: unknown }, via: Via, now: Date = new Date()): Promise<Refused | { resumed: boolean; asked: boolean; sentence: string }> {
  const a = await getAudience(db, id);
  if (!a || a.state === "removed") return { error: START_REFUSE.removed };
  if (a.state !== "paused") return { error: START_REFUSE.notPaused };
  if (a.ask) return { error: START_REFUSE.waiting };
  const right = startRightOf(by, via);
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 1000) || null : null;
  return db.transaction(async (tx) => {
    if (right === "release") {
      await resumeNow(tx, a, by, now);
      return { resumed: true, asked: false, sentence: "Resumed: each destination catches up now." };
    }
    await tx.update(adAudiences).set({ askedBy: by.id, askedByAgent: by.kind === "agent", askedAt: now, askNote: note, askedFor: "resume", askedFingerprint: a.fingerprint, updatedAt: now }).where(eq(adAudiences.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "paid.audience_asked", targetType: "ad_audience", targetId: id, meta: { for: "resume", by_agent: by.kind === "agent" } });
    await tellManagers(tx, { topic: "asks", tone: "accent", title: `${by.name} asks to resume ${a.name}`, body: "Nothing leaves until a person resumes it.", href: `/ads/${id}`, groupKey: `ad-audience-ask:${id}` });
    return { resumed: false, asked: true, sentence: ASK_WAITS };
  });
}
