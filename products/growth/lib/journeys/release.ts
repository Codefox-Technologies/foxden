import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { readRules } from "@/lib/audience/rules/tree";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, Tx } from "@/lib/db/client";
import { journeyEnrolments, journeys, journeyVersions, segments } from "@/lib/db/schema";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { blockedSentence, checkJourney, dealCountsHidden, journeyFingerprint, type JourneyCheck } from "./check";
import { conditionsOf, places, type Condition, type JourneyDefinition } from "./definition";
import { journeyWithVersions, workingVersion, type JourneyRow, type JourneyWithVersions, type VersionRow } from "./journeys";
import { frozenStepTranslations } from "./step-translations";
import { tellApproved, tellSentBack, tellWaiting } from "./notify";
import { localDay } from "./time";
import { JOURNEY_REFUSE } from "./words";
import { people, placed, split } from "./moves";
import { readsActivity } from "@/lib/scoring/journeys";

/**
 * A person who can manage the app, on a screen, releases; a tool call while the hold is on asks, and the version
 * waits for a person on the journey's page, never through a tool. Every release checks Before it starts again and
 * takes the fingerprint again under the journey's lock, so what goes is what was looked at.
 */

const HOLD = {
  alreadyAsked: "It waits for a person already: they let it go, or send it back, on its page.",
  onItsPage: "It waits for a person: let it go, or send it back, on its page.",
} as const;

const NOTE_MAX = 1_000;
export const REASON_MAX = 500;
const DAY = 86_400_000;

async function releaseRight(db: Db | Tx, by: User, via: Via): Promise<"release" | "ask" | Refused> {
  if (by.kind !== "agent" && !canManage(by)) return { error: JOURNEY_REFUSE.release };
  return (await mustAsk(db, by, via)) ? "ask" : "release";
}

function noteOf(raw: unknown): Refused | string | null {
  const note = typeof raw === "string" ? raw.trim() : "";
  if (note.length > NOTE_MAX) return { error: JOURNEY_REFUSE.noteLong };
  return note || null;
}

/** The most more people may enter than the releaser saw before the release is refused. */
const cohortSlack = (seen: number): number => Math.max(10, Math.ceil(seen * 0.05));

/**
 * A live journey then never changes under an edit to a segment until a person publishes again. A frozen-list segment
 * keeps its members, rules null.
 */
async function freezeSegments(tx: Tx, def: JourneyDefinition, now: Date): Promise<JourneyDefinition> {
  const copy = structuredClone(def);
  const ids = [...new Set(conditionsOf(copy).flatMap((c) => (c.condition.kind === "segment" ? [c.condition.segment_id] : [])))];
  if (!ids.length) return copy;
  const rows = await tx.select().from(segments).where(inArray(segments.id, ids)).for("share");
  const byId = new Map(rows.map((r) => [r.id, r]));
  const freeze = (c: Condition | null | undefined) => {
    if (!c || c.kind !== "segment") return;
    const row = byId.get(c.segment_id);
    if (!row) return;
    const read = row.kind === "dynamic" ? readRules(row.rules) : null;
    c.frozen = { name: row.name, segment_kind: row.kind, rules: read && !("error" in read) ? read.rules : null, at: now.toISOString() };
  };
  if (copy.trigger.kind === "matches") freeze(copy.trigger.condition);
  for (const p of places(copy)) if (p.step.kind === "branch") freeze(p.step.condition);
  freeze(copy.exit.when);
  freeze(copy.goal?.condition);
  return copy;
}

function triggerBookkeeping(def: JourneyDefinition, cohortCap: number | null, now: Date) {
  const t = def.trigger;
  const conditional = t.kind === "matches" || t.kind === "quiet";
  const today = localDay(now, def.time_zone);
  // A date trigger counts today's anniversaries (yesterday is done); a quiet trigger's cohort is today's scan.
  const yesterday = localDay(new Date(now.getTime() - DAY), def.time_zone);
  return {
    scanFrom: now,
    nextScanAt: now,
    datesThrough: t.kind === "date" ? yesterday : today,
    cohortPending: conditional,
    cohortCap: conditional && t.at_start === "enter" ? cohortCap : null,
  };
}

interface Seen {
  fingerprint?: unknown;
  entrants?: unknown;
}

/** Taken again under the lock. */
async function stillAsSeen(tx: Tx, version: VersionRow, check: JourneyCheck, seen: Seen): Promise<Refused | null> {
  if (seen.fingerprint !== undefined && seen.fingerprint !== null && seen.fingerprint !== "") {
    if ((await journeyFingerprint(tx, version, { lock: true })) !== seen.fingerprint) return { error: JOURNEY_REFUSE.changed };
  }
  const saw = typeof seen.entrants === "number" ? seen.entrants : typeof seen.entrants === "string" && seen.entrants !== "" ? Number(seen.entrants) : null;
  if (saw !== null && Number.isFinite(saw) && check.cohort !== null && check.cohort > saw + cohortSlack(saw)) return { error: JOURNEY_REFUSE.cohort(saw, check.cohort) };
  return null;
}

async function locked(tx: Tx, j: JourneyWithVersions): Promise<Refused | { journey: JourneyRow; version: VersionRow }> {
  const [journey] = await tx.select().from(journeys).where(eq(journeys.id, j.journey.id)).for("update").limit(1);
  if (!journey || !j.draft) return { error: JOURNEY_REFUSE.changed };
  const [version] = await tx.select().from(journeyVersions).where(eq(journeyVersions.id, j.draft.id)).for("update").limit(1);
  if (!version || version.revision !== j.draft.revision || version.state !== j.draft.state || journey.state !== j.journey.state) return { error: JOURNEY_REFUSE.changed };
  return { journey, version };
}

export interface Released {
  journey: JourneyRow;
  version: VersionRow;
  waiting: boolean;
  entrants: number | null;
  moved: number;
  stayed: number;
}

export async function startJourney(db: Db, by: User, id: string, input: Seen & { note?: unknown; via: Via }, now: Date = new Date()): Promise<Refused | Released> {
  const may = await releaseRight(db, by, input.via);
  if (typeof may === "object") return may;
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  if (j.journey.state === "archived") return { error: JOURNEY_REFUSE.archived };
  if (j.journey.startedAt) return { error: JOURNEY_REFUSE.started };
  // A journey that reads Fennec's deals starts only by a person who may see revenue: anyone else's start is an ask,
  // hold on or off, and no count of it reaches them.
  const hidden = await dealCountsHidden(db, workingVersion(j)!.definition, by);
  const right = hidden ? "ask" : may;
  if (j.draft?.state === "waiting") return { error: right === "ask" ? HOLD.alreadyAsked : HOLD.onItsPage };
  const note = right === "ask" ? noteOf(input.note) : null;
  if (note && typeof note === "object") return note;
  const check = await checkJourney(db, j, by, now);
  const blocked = blockedSentence(check.blocking);
  if (blocked) return { error: blocked };
  // What they say they saw is not held against it, and the ask and its answer carry no number.
  const seen = hidden ? { ...input, entrants: undefined } : input;
  return db.transaction(async (tx) => {
    const l = await locked(tx, j);
    if ("error" in l) return l;
    const stale = await stillAsSeen(tx, l.version, check, seen);
    if (stale) return stale;
    if (right === "ask") return ask(tx, by, l.journey, l.version, "start", note as string | null, null, hidden ? null : check.cohort, now);
    return hideEntrants(await commitStart(tx, by, l.journey, l.version, { cohort: check.cohort, seen: seen.entrants, approvedBy: null }, now), hidden);
  });
}

/**
 * The people in it move onto the new path where they stand (unless `move` is false); a changed trigger reads from
 * now.
 */
export async function publishJourney(db: Db, by: User, id: string, input: Seen & { move?: unknown; note?: unknown; via: Via }, now: Date = new Date()): Promise<Refused | Released> {
  const may = await releaseRight(db, by, input.via);
  if (typeof may === "object") return may;
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  if (j.journey.state === "archived") return { error: JOURNEY_REFUSE.archived };
  if (!j.journey.startedAt) return { error: JOURNEY_REFUSE.notStartedPublish };
  if (!j.draft) return { error: "There is no change to publish: change the journey first." };
  const hidden = await dealCountsHidden(db, j.draft.definition, by);
  const right = hidden ? "ask" : may;
  if (j.draft.state === "waiting") return { error: right === "ask" ? HOLD.alreadyAsked : HOLD.onItsPage };
  const note = right === "ask" ? noteOf(input.note) : null;
  if (note && typeof note === "object") return note;
  const move = input.move === undefined || input.move === null || input.move === "" ? true : input.move === true || input.move === "true" || input.move === "on";
  const check = await checkJourney(db, j, by, now);
  const blocked = blockedSentence(check.blocking);
  if (blocked) return { error: blocked };
  const seen = hidden ? { ...input, entrants: undefined } : input;
  return db.transaction(async (tx) => {
    const l = await locked(tx, j);
    if ("error" in l) return l;
    const stale = await stillAsSeen(tx, l.version, check, seen);
    if (stale) return stale;
    if (right === "ask") return ask(tx, by, l.journey, l.version, "publish", note as string | null, move, hidden ? null : check.cohort, now);
    return hideEntrants(await commitPublish(tx, by, l.journey, l.version, { move, cohort: check.cohort, seen: seen.entrants, approvedBy: null }, now), hidden);
  });
}

/** No count of who entered, for a person counts are kept from. */
function hideEntrants<T extends Refused | Released>(done: T, hidden: boolean): T {
  return hidden && !("error" in done) ? { ...done, entrants: null } : done;
}

async function ask(tx: Tx, by: User, journey: JourneyRow, version: VersionRow, kind: "start" | "publish", note: string | null, move: boolean | null, cohort: number | null, now: Date): Promise<Released> {
  const [v] = await tx
    .update(journeyVersions)
    .set({ state: "waiting", askKind: kind, askedBy: by.id, askedAt: now, askNote: note, askMove: move, sentBackBy: null, sentBackAt: null, sentBackReason: null, updatedAt: now })
    .where(eq(journeyVersions.id, version.id))
    .returning();
  const [j] = await tx.update(journeys).set({ preparedByAgent: journey.preparedByAgent || by.kind === "agent", updatedAt: now }).where(eq(journeys.id, journey.id)).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.asked", targetType: "journey", targetId: journey.id, meta: { kind, entrants: cohort } });
  await tellWaiting(tx, journey, kind);
  return { journey: j!, version: v!, waiting: true, entrants: cohort, moved: 0, stayed: 0 };
}

interface Commit {
  cohort: number | null;
  seen?: unknown;
  approvedBy: string | null;
}

const seenOrNow = (seen: unknown, now: number | null): number | null => {
  const n = typeof seen === "number" ? seen : typeof seen === "string" && seen !== "" ? Number(seen) : NaN;
  return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : now;
};

async function commitStart(tx: Tx, by: User, journey: JourneyRow, version: VersionRow, c: Commit, now: Date): Promise<Released> {
  const definition = await freezeSegments(tx, version.definition, now);
  // The ready step translations freeze onto the version: its carriers send what this person started, never the rows as
  // they might stand later.
  const frozenTranslations = await frozenStepTranslations(tx, version, now);
  const entrants = seenOrNow(c.seen, c.cohort);
  const byAgent = by.kind === "agent";
  const [v] = await tx
    .update(journeyVersions)
    .set({ state: "live", definition, frozenTranslations, publishedBy: by.id, publishedAt: now, approvedBy: c.approvedBy, releasedByAgent: byAgent, entrants, updatedAt: now })
    .where(eq(journeyVersions.id, version.id))
    .returning();
  const [j] = await tx
    .update(journeys)
    .set({
      state: "live",
      liveVersionId: version.id,
      draftVersionId: null,
      readsActivity: readsActivity(definition),
      topicId: definition.topic_id,
      startedAt: now,
      startedBy: c.approvedBy ?? by.id,
      watchFrom: now,
      nextCheckAt: new Date(now.getTime() + 5 * 60_000),
      ...triggerBookkeeping(definition, entrants, now),
      updatedAt: now,
    })
    .where(eq(journeys.id, journey.id))
    .returning();
  await writeAudit(tx, {
    actor: { type: "user", id: by.id },
    action: "journey.started",
    targetType: "journey",
    targetId: journey.id,
    meta: { entrants: entrants ?? 0, ...(c.approvedBy ? { approved: true } : {}), ...(byAgent ? { by_agent: true } : {}) },
  });
  return { journey: j!, version: v!, waiting: false, entrants, moved: 0, stayed: 0 };
}

async function commitPublish(tx: Tx, by: User, journey: JourneyRow, version: VersionRow, c: Commit & { move: boolean }, now: Date): Promise<Released> {
  const definition = await freezeSegments(tx, version.definition, now);
  const frozenTranslations = await frozenStepTranslations(tx, version, now);
  const [old] = await tx.select().from(journeyVersions).where(and(eq(journeyVersions.journeyId, journey.id), eq(journeyVersions.state, "live"))).for("update").limit(1);
  const groups = await placed(tx, journey.id);
  const defs = groups.length ? await tx.select({ id: journeyVersions.id, definition: journeyVersions.definition }).from(journeyVersions).where(inArray(journeyVersions.id, [...new Set(groups.map((g) => g.versionId))])) : [];
  const { move, stay } = c.move ? split(groups, new Map(defs.map((d) => [d.id, d.definition])), definition) : { move: [], stay: groups };
  const moved = people(move);
  const stayed = people(stay);
  const movers = move.filter((g) => g.versionId !== version.id).flatMap((g) => g.ids);
  for (let i = 0; i < movers.length; i += 1_000) {
    await tx.update(journeyEnrolments).set({ versionId: version.id }).where(inArray(journeyEnrolments.id, movers.slice(i, i + 1_000)));
  }
  // People waiting to enter follow the live version when they are let in.
  await tx.execute(sql`UPDATE journey_enrolments SET version_id = ${version.id} WHERE journey_id = ${journey.id} AND state = 'held'`);
  if (old) await tx.update(journeyVersions).set({ state: "retired", retiredAt: now, updatedAt: now }).where(eq(journeyVersions.id, old.id));
  const byAgent = by.kind === "agent";
  const triggerChanged = !old || stable(old.definition.trigger) !== stable(definition.trigger);
  const entrants = triggerChanged ? seenOrNow(c.seen, c.cohort) : null;
  const [v] = await tx
    .update(journeyVersions)
    .set({ state: "live", definition, frozenTranslations, publishedBy: by.id, publishedAt: now, approvedBy: c.approvedBy, releasedByAgent: byAgent, entrants, moved, stayed, updatedAt: now })
    .where(eq(journeyVersions.id, version.id))
    .returning();
  const [j] = await tx
    .update(journeys)
    .set({ liveVersionId: version.id, draftVersionId: null, readsActivity: readsActivity(definition), ...(triggerChanged ? triggerBookkeeping(definition, entrants, now) : {}), nextCheckAt: now, updatedAt: now })
    .where(eq(journeys.id, journey.id))
    .returning();
  await writeAudit(tx, {
    actor: { type: "user", id: by.id },
    action: "journey.published",
    targetType: "journey",
    targetId: journey.id,
    meta: { version: version.number, moved, stayed, ...(c.approvedBy ? { approved: true } : {}), ...(byAgent ? { by_agent: true } : {}) },
  });
  return { journey: j!, version: v!, waiting: false, entrants, moved, stayed };
}

/** On its page (no tool), with the fingerprint the page was drawn with matched. */
export async function releaseWaitingJourney(db: Db, by: User, id: string, input: Seen & { move?: unknown } = {}, now: Date = new Date()): Promise<Refused | Released> {
  if (by.kind === "agent" || !canManage(by)) return { error: JOURNEY_REFUSE.releaseWaiting };
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  if (j.draft?.state !== "waiting") return { error: JOURNEY_REFUSE.notWaiting };
  if (input.fingerprint === undefined || input.fingerprint === null || input.fingerprint === "") return { error: JOURNEY_REFUSE.changed };
  const check = await checkJourney(db, j, by, now);
  const blocked = blockedSentence(check.blocking);
  if (blocked) return { error: blocked };
  const kind = j.draft.askKind ?? (j.journey.startedAt ? "publish" : "start");
  const move = input.move === undefined || input.move === null || input.move === "" ? (j.draft.askMove ?? true) : input.move === true || input.move === "true" || input.move === "on";
  return db.transaction(async (tx) => {
    const l = await locked(tx, j);
    if ("error" in l) return l;
    const stale = await stillAsSeen(tx, l.version, check, input);
    if (stale) return stale;
    const done = kind === "start" ? await commitStart(tx, by, l.journey, l.version, { cohort: check.cohort, seen: input.entrants, approvedBy: by.id }, now) : await commitPublish(tx, by, l.journey, l.version, { move, cohort: check.cohort, seen: input.entrants, approvedBy: by.id }, now);
    await tellApproved(tx, l.version.askedBy, l.journey, kind, by.id);
    return done;
  });
}

export async function sendBackJourney(db: Db, by: User, id: string, rawReason: unknown, now: Date = new Date()): Promise<Refused | { journey: JourneyRow; version: VersionRow }> {
  if (by.kind === "agent" || !canManage(by)) return { error: JOURNEY_REFUSE.releaseWaiting };
  const reason = typeof rawReason === "string" ? rawReason.trim() : "";
  if (!reason) return { error: JOURNEY_REFUSE.sendBackEmpty };
  if (reason.length > REASON_MAX) return { error: JOURNEY_REFUSE.sendBackLong };
  return db.transaction(async (tx) => {
    const [journey] = await tx.select().from(journeys).where(eq(journeys.id, id)).for("update").limit(1);
    if (!journey) return { error: JOURNEY_REFUSE.notFound };
    const [waiting] = await tx.select().from(journeyVersions).where(and(eq(journeyVersions.journeyId, id), eq(journeyVersions.state, "waiting"))).for("update").limit(1);
    if (!waiting) return { error: JOURNEY_REFUSE.notWaiting };
    const [v] = await tx
      .update(journeyVersions)
      .set({ state: "draft", sentBackBy: by.id, sentBackAt: now, sentBackReason: reason, revision: waiting.revision + 1, updatedAt: now })
      .where(eq(journeyVersions.id, waiting.id))
      .returning();
    const [j] = await tx.update(journeys).set({ updatedAt: now }).where(eq(journeys.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.sent_back", targetType: "journey", targetId: id });
    await tellSentBack(tx, waiting.askedBy, journey, reason, by.id);
    return { journey: j!, version: v! };
  });
}
