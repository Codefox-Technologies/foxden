import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, Tx } from "@/lib/db/client";
import { enrolments, sequences, sequenceVersions, type SequenceRow, type SequenceVersionRow } from "@/lib/db/schema";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { checkSequence } from "./check";
import { letHandoverIn } from "./handover";
import { versionPrint } from "./fingerprint";
import { sequenceWithVersions } from "./sequences";
import { SEQUENCE_REFUSE } from "./words";

/**
 * A person who can manage Growth, on a screen, releases; a tool call while the hold is on asks, and is let go on the
 * sequence's page, never through a tool. Every release names the version print that was read, taken again under the
 * lock: a save in between makes it stale. Pausing is anyone's and never held; resuming is a person's while the hold
 * is on.
 */

const NOTE_MAX = 500;

async function releaseRight(db: Db | Tx, by: User, via: Via): Promise<"release" | "ask" | Refused> {
  if (by.kind !== "agent" && !canManage(by)) return { error: SEQUENCE_REFUSE.manage };
  return (await mustAsk(db, by, via)) ? "ask" : "release";
}

function noteOf(raw: unknown): Refused | string | null {
  const note = typeof raw === "string" ? raw.trim() : "";
  if (note.length > NOTE_MAX) return { error: SEQUENCE_REFUSE.noteLong };
  return note || null;
}

const printOf = (raw: unknown): string | null => (typeof raw === "string" && raw.trim() ? raw.trim() : null);

export interface SequenceReleased {
  sequence: SequenceRow;
  version: SequenceVersionRow;
  /** True when it was asked for and waits for a person. */
  waiting: boolean;
}

/** Locked, unchanged since they were read, and still the version the print names. */
async function lockedDraft(tx: Tx, id: string, seen: SequenceVersionRow, print: string): Promise<Refused | { sequence: SequenceRow; version: SequenceVersionRow; live: SequenceVersionRow | null }> {
  const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, id)).for("update").limit(1);
  if (!sequence) return { error: SEQUENCE_REFUSE.notFound };
  const [version] = await tx.select().from(sequenceVersions).where(eq(sequenceVersions.id, seen.id)).for("update").limit(1);
  if (!version || version.revision !== seen.revision || version.state !== seen.state) return { error: SEQUENCE_REFUSE.changed };
  if (versionPrint(version.definition) !== print) return { error: SEQUENCE_REFUSE.changed };
  const [live] = await tx.select().from(sequenceVersions).where(and(eq(sequenceVersions.sequenceId, id), eq(sequenceVersions.state, "live"))).for("update").limit(1);
  return { sequence, version, live: live ?? null };
}

/** The first thing that blocks a start, as a sentence, or null. */
async function blockedBy(db: Db | Tx, version: SequenceVersionRow): Promise<string | null> {
  const check = await checkSequence(db, version.definition);
  return check.blocking[0]?.sentence ?? null;
}

async function ask(tx: Tx, by: User, sequence: SequenceRow, version: SequenceVersionRow, print: string, note: string | null, now: Date): Promise<SequenceReleased> {
  const [v] = await tx.update(sequenceVersions).set({ state: "waiting", askedBy: by.id, askedAt: now, askNote: note, askedPrint: print, sentBackBy: null, sentBackAt: null, sentBackNote: null }).where(eq(sequenceVersions.id, version.id)).returning();
  const [s] = await tx.update(sequences).set({ updatedAt: now }).where(eq(sequences.id, sequence.id)).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_asked", targetType: "sequence", targetId: sequence.id, meta: { version: version.number } });
  const what = sequence.state === "draft" ? "start" : "publish a change to";
  await tellManagers(tx, { topic: "asks", tone: "accent", title: `${by.name || "An assistant"} asks to ${what} ${sequence.name}`, body: note ?? "It waits for you: let it go, or send it back with a reason.", href: `/outreach/${sequence.id}`, groupKey: `sequence:${sequence.id}:ask` });
  return { sequence: s!, version: v!, waiting: true };
}

async function commit(tx: Tx, by: User, sequence: SequenceRow, version: SequenceVersionRow, live: SequenceVersionRow | null, print: string, now: Date): Promise<SequenceReleased> {
  if (live) await tx.update(sequenceVersions).set({ state: "retired" }).where(eq(sequenceVersions.id, live.id));
  const [v] = await tx.update(sequenceVersions).set({ state: "live", releasedBy: by.id, releasedAt: now, releasedPrint: print }).where(eq(sequenceVersions.id, version.id)).returning();
  // A paused sequence stays paused through a publish.
  const state = live ? sequence.state : "live";
  const [s] = await tx.update(sequences).set({ state, updatedAt: now }).where(eq(sequences.id, sequence.id)).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: live ? "outreach.sequence_published" : "outreach.sequence_started", targetType: "sequence", targetId: sequence.id, meta: { version: version.number } });
  // Handed over from Fennec: its first start lets its waiting people go on.
  if (!live && sequence.fennecSequenceId) await letHandoverIn(tx, by, s!, v!, now);
  return { sequence: s!, version: v!, waiting: false };
}

async function release(db: Db, by: User, id: string, input: { fingerprint?: unknown; note?: unknown; via: Via }, kind: "start" | "publish", now: Date): Promise<Refused | SequenceReleased> {
  const may = await releaseRight(db, by, input.via);
  if (typeof may === "object") return may;
  const s = await sequenceWithVersions(db, id);
  if (!s) return { error: SEQUENCE_REFUSE.notFound };
  if (s.sequence.state === "archived") return { error: SEQUENCE_REFUSE.archived };
  if (kind === "start" && s.live) return { error: SEQUENCE_REFUSE.started };
  if (kind === "publish" && !s.live) return { error: SEQUENCE_REFUSE.notStarted };
  if (!s.draft) return { error: SEQUENCE_REFUSE.noDraft };
  if (s.draft.state === "waiting") return { error: may === "ask" ? SEQUENCE_REFUSE.alreadyAsked : SEQUENCE_REFUSE.onItsPage };
  const print = printOf(input.fingerprint);
  if (!print) return { error: SEQUENCE_REFUSE.print };
  const note = may === "ask" ? noteOf(input.note) : null;
  if (note && typeof note === "object") return note;
  const blocked = await blockedBy(db, s.draft);
  if (blocked) return { error: blocked };
  return db.transaction(async (tx) => {
    const l = await lockedDraft(tx, id, s.draft!, print);
    if ("error" in l) return l;
    if (may === "ask") return ask(tx, by, l.sequence, l.version, print, note as string | null, now);
    return commit(tx, by, l.sequence, l.version, l.live, print, now);
  });
}

/** Against the version print read. Through a tool while the hold is on, it asks. */
export function startSequence(db: Db, by: User, id: string, input: { fingerprint?: unknown; note?: unknown; via: Via }, now: Date = new Date()): Promise<Refused | SequenceReleased> {
  return release(db, by, id, input, "start", now);
}

/** Against the version print read. Through a tool while the hold is on, it asks. */
export function publishSequence(db: Db, by: User, id: string, input: { fingerprint?: unknown; note?: unknown; via: Via }, now: Date = new Date()): Promise<Refused | SequenceReleased> {
  return release(db, by, id, input, "publish", now);
}

export interface ShownSettings {
  dailyNew?: unknown;
  ruleEntries?: unknown;
}

/** The settings as the card posts them, or null when it posted none. */
function settingsOf(raw: ShownSettings | undefined): { dailyNew: number; ruleEntries: boolean } | null {
  if (!raw || raw.dailyNew === undefined || raw.dailyNew === null || raw.ruleEntries === undefined || raw.ruleEntries === null) return null;
  return { dailyNew: Number(raw.dailyNew), ruleEntries: raw.ruleEntries === true || raw.ruleEntries === "1" || raw.ruleEntries === "true" };
}

/** A change to the print, or to the daily limit and rule entries the card drew, makes it stale. */
export async function releaseWaitingSequence(db: Db, by: User, id: string, input: { fingerprint?: unknown; settings?: ShownSettings }, now: Date = new Date()): Promise<Refused | SequenceReleased> {
  if (by.kind === "agent" || !canManage(by)) return { error: SEQUENCE_REFUSE.manage };
  const s = await sequenceWithVersions(db, id);
  if (!s) return { error: SEQUENCE_REFUSE.notFound };
  if (s.sequence.state === "archived") return { error: SEQUENCE_REFUSE.archived };
  // A save after the ask sent it back to a draft: what the person was shown is not what would go.
  if (!s.draft || s.draft.state !== "waiting") return { error: s.draft ? SEQUENCE_REFUSE.changed : SEQUENCE_REFUSE.notWaiting };
  const print = printOf(input.fingerprint);
  if (!print) return { error: SEQUENCE_REFUSE.print };
  const shown = settingsOf(input.settings);
  const blocked = await blockedBy(db, s.draft);
  if (blocked) return { error: blocked };
  return db.transaction(async (tx) => {
    const l = await lockedDraft(tx, id, s.draft!, print);
    if ("error" in l) return l;
    if (shown && (shown.dailyNew !== l.sequence.dailyNew || shown.ruleEntries !== l.sequence.ruleEntries)) return { error: SEQUENCE_REFUSE.changed };
    const done = await commit(tx, by, l.sequence, l.version, l.live, print, now);
    await tellPerson(tx, l.version.askedBy, { topic: "answers", tone: "success", title: `${by.name || "A person"} ${l.live ? "published your change to" : "started"} ${l.sequence.name}`, body: "As you asked.", href: `/outreach/${id}`, groupKey: `sequence:${id}:answer` }, by.id);
    return done;
  });
}

export async function sendBackSequence(db: Db, by: User, id: string, rawNote: unknown, now: Date = new Date()): Promise<Refused | { sequence: SequenceRow; version: SequenceVersionRow }> {
  if (by.kind === "agent" || !canManage(by)) return { error: SEQUENCE_REFUSE.manage };
  const note = noteOf(rawNote);
  if (note && typeof note === "object") return note;
  return db.transaction(async (tx) => {
    const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, id)).for("update").limit(1);
    if (!sequence) return { error: SEQUENCE_REFUSE.notFound };
    const [waiting] = await tx.select().from(sequenceVersions).where(and(eq(sequenceVersions.sequenceId, id), eq(sequenceVersions.state, "waiting"))).for("update").limit(1);
    if (!waiting) return { error: SEQUENCE_REFUSE.notWaiting };
    const [version] = await tx
      .update(sequenceVersions)
      .set({ state: "draft", sentBackBy: by.id, sentBackAt: now, sentBackNote: note as string | null, askedBy: null, askedAt: null, askNote: null, askedPrint: null })
      .where(eq(sequenceVersions.id, waiting.id))
      .returning();
    const [row] = await tx.update(sequences).set({ updatedAt: now }).where(eq(sequences.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_sent_back", targetType: "sequence", targetId: id, meta: { version: waiting.number } });
    await tellPerson(tx, waiting.askedBy, { topic: "answers", tone: "warning", title: `${by.name || "A person"} sent back ${sequence.name}`, body: note as string | null, href: `/outreach/${id}`, groupKey: `sequence:${id}:answer` }, by.id);
    return { sequence: row!, version: version! };
  });
}

/** Never held. Replies and stops still apply. */
export async function pauseSequence(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | SequenceRow> {
  return db.transaction(async (tx) => {
    const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, id)).for("update").limit(1);
    if (!sequence) return { error: SEQUENCE_REFUSE.notFound };
    if (sequence.state !== "live") return { error: SEQUENCE_REFUSE.pauseOnly };
    const [row] = await tx.update(sequences).set({ state: "paused", pausedBy: by.id, pausedAt: now, updatedAt: now }).where(eq(sequences.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_paused", targetType: "sequence", targetId: id });
    return row!;
  });
}

/** Through a tool, only while the hold is off. */
export async function resumeSequence(db: Db, by: User, id: string, via: Via, now: Date = new Date()): Promise<Refused | SequenceRow> {
  if (by.kind === "agent" || !canManage(by)) return { error: SEQUENCE_REFUSE.resume };
  if (await mustAsk(db, by, via)) return { error: SEQUENCE_REFUSE.resumeHold };
  return db.transaction(async (tx) => {
    const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, id)).for("update").limit(1);
    if (!sequence) return { error: SEQUENCE_REFUSE.notFound };
    if (sequence.state !== "paused") return { error: SEQUENCE_REFUSE.resumeOnly };
    const [live] = await tx.select().from(sequenceVersions).where(and(eq(sequenceVersions.sequenceId, id), eq(sequenceVersions.state, "live")));
    if (!live) return { error: SEQUENCE_REFUSE.notStarted };
    const blocked = await blockedBy(tx, live);
    if (blocked) return { error: blocked };
    const [row] = await tx.update(sequences).set({ state: "live", pausedBy: null, pausedAt: null, updatedAt: now }).where(eq(sequences.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_resumed", targetType: "sequence", targetId: id });
    return row!;
  });
}

/** Only once nobody is in it or waiting to go in. */
export async function archiveSequence(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | SequenceRow> {
  if (by.kind === "agent" || !canManage(by)) return { error: SEQUENCE_REFUSE.archive };
  return db.transaction(async (tx) => {
    const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, id)).for("update").limit(1);
    if (!sequence) return { error: SEQUENCE_REFUSE.notFound };
    if (sequence.state === "archived") return sequence;
    const [busy] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(enrolments)
      .where(and(eq(enrolments.sequenceId, id), inArray(enrolments.state, ["waiting", "active", "paused"])));
    if ((busy?.n ?? 0) > 0) return { error: SEQUENCE_REFUSE.archiveBusy(busy!.n) };
    const [row] = await tx.update(sequences).set({ state: "archived", archivedAt: now, updatedAt: now }).where(eq(sequences.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_archived", targetType: "sequence", targetId: id });
    return row!;
  });
}
