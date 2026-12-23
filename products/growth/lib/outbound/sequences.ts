import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { enrolments, outreachMailboxes, sequences, sequenceVersions, type SequenceRow, type SequenceVersionRow } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { isZone } from "@/lib/time/zones";
import { readDefinition, SEQUENCE_LIMITS, type SequenceDefinition, type VariantKey } from "./definition";
import { versionPrint } from "./fingerprint";
import { isSequenceStarter, STARTER_WORDS, starterDefinition, type SequenceStarter } from "./starters";
import { keepOnly } from "./variants";
import { SEQUENCE_COPY, SEQUENCE_REFUSE } from "./words";

/**
 * A draft sends nothing, so anyone who can use Growth may write one. A stale save is refused; a change to a version
 * that waits for a person sends the ask back to a draft, so what a person releases is always what was asked.
 */

export interface SequenceWithVersions {
  sequence: SequenceRow;
  draft: SequenceVersionRow | null;
  live: SequenceVersionRow | null;
}

export const workingVersion = (s: SequenceWithVersions): SequenceVersionRow | null => s.draft ?? s.live;

export async function sequenceWithVersions(dbx: DbOrTx, id: string): Promise<SequenceWithVersions | null> {
  const [sequence] = await dbx.select().from(sequences).where(eq(sequences.id, id)).limit(1);
  if (!sequence) return null;
  const versions = await dbx
    .select()
    .from(sequenceVersions)
    .where(and(eq(sequenceVersions.sequenceId, id), inArray(sequenceVersions.state, ["draft", "waiting", "live"])));
  return { sequence, draft: versions.find((v) => v.state === "draft" || v.state === "waiting") ?? null, live: versions.find((v) => v.state === "live") ?? null };
}

export async function listSequences(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<SequenceRow[]> {
  return dbx
    .select()
    .from(sequences)
    .where(opts.archived ? sql`true` : isNull(sequences.archivedAt))
    .orderBy(desc(sequences.updatedAt), desc(sequences.id));
}

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: SEQUENCE_REFUSE.nameEmpty };
  if (name.length > SEQUENCE_LIMITS.name) return { error: SEQUENCE_REFUSE.nameLong };
  return name;
}

function cleanDescription(raw: unknown): string | Refused {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length > SEQUENCE_LIMITS.description) return { error: SEQUENCE_REFUSE.descriptionLong };
  return text;
}

function cleanDailyNew(raw: unknown): number | Refused {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isInteger(n) || n < SEQUENCE_LIMITS.dailyNew.min || n > SEQUENCE_LIMITS.dailyNew.max) return { error: SEQUENCE_REFUSE.dailyNew };
  return n;
}

/** The maker's own active ones, else every active one. */
export async function defaultMailboxes(dbx: DbOrTx, by: User): Promise<string[]> {
  const live = await dbx
    .select({ id: outreachMailboxes.id, owner: outreachMailboxes.ownerId })
    .from(outreachMailboxes)
    .where(and(eq(outreachMailboxes.state, "active"), isNull(outreachMailboxes.removedAt)))
    .orderBy(outreachMailboxes.createdAt, outreachMailboxes.id);
  const own = live.filter((m) => m.owner === by.id);
  return (own.length ? own : live).slice(0, SEQUENCE_LIMITS.mailboxes).map((m) => m.id);
}

export async function insertSequence(tx: Tx, by: User, input: { name: string; description: string; timeZone: string; dailyNew?: number; ruleEntries?: boolean; definition: SequenceDefinition }, now: Date): Promise<SequenceRow> {
  const id = newId("seq");
  const [row] = await tx
    .insert(sequences)
    .values({ id, name: input.name, description: input.description, state: "draft", ownerId: by.kind === "agent" ? null : by.id, timeZone: input.timeZone, dailyNew: input.dailyNew ?? SEQUENCE_LIMITS.dailyNew.default, ruleEntries: input.ruleEntries ?? true, createdBy: by.id, createdAt: now, updatedAt: now })
    .returning();
  await tx.insert(sequenceVersions).values({ id: newId("sqv"), sequenceId: id, number: 1, state: "draft", definition: input.definition, fingerprint: versionPrint(input.definition), createdAt: now });
  return row!;
}

/** Its zone is the one given, else UTC. */
export async function createSequence(db: Db, by: User, input: { name?: unknown; starter?: unknown; timeZone?: unknown } = {}, now: Date = new Date()): Promise<Refused | SequenceRow> {
  const asked = input.starter === undefined || input.starter === null || input.starter === "" ? "blank" : input.starter;
  if (!isSequenceStarter(asked)) return { error: SEQUENCE_REFUSE.badStarter };
  const starter: SequenceStarter = asked;
  const zone = input.timeZone === undefined || input.timeZone === null || input.timeZone === "" ? "UTC" : input.timeZone;
  if (!isZone(zone)) return { error: SEQUENCE_REFUSE.badZone };
  const name = cleanName(input.name === undefined || input.name === "" || input.name === null ? STARTER_WORDS[starter].name : input.name);
  if (refused(name)) return name;
  const definition = starterDefinition(starter, await defaultMailboxes(db, by));
  return db.transaction(async (tx) => {
    const row = await insertSequence(tx, by, { name, description: starter === "blank" ? "" : STARTER_WORDS[starter].line, timeZone: zone, definition }, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_saved", targetType: "sequence", targetId: row.id, meta: { starter } });
    return row;
  });
}

export async function duplicateSequence(db: DbOrTx, by: User, id: string, input: { name?: unknown } = {}, now: Date = new Date()): Promise<Refused | SequenceRow> {
  const s = await sequenceWithVersions(db, id);
  if (!s) return { error: SEQUENCE_REFUSE.notFound };
  const source = workingVersion(s);
  if (!source) return { error: SEQUENCE_REFUSE.notFound };
  const name = cleanName(input.name === undefined || input.name === "" || input.name === null ? SEQUENCE_COPY.copyOf(s.sequence.name).slice(0, SEQUENCE_LIMITS.name) : input.name);
  if (refused(name)) return name;
  return db.transaction(async (tx) => {
    const row = await insertSequence(
      tx,
      by,
      { name, description: s.sequence.description, timeZone: s.sequence.timeZone, dailyNew: s.sequence.dailyNew, ruleEntries: s.sequence.ruleEntries, definition: structuredClone(source.definition) },
      now,
    );
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_saved", targetType: "sequence", targetId: row.id, meta: { from: id } });
    return row;
  });
}

export interface SequenceChange {
  /** A tool may leave it out. */
  revision?: unknown;
  name?: unknown;
  description?: unknown;
  definition?: unknown;
  dailyNew?: unknown;
  ruleEntries?: unknown;
  timeZone?: unknown;
  /** A tool by default, so a caller that does not say is held. */
  via?: Via;
}

export interface SequenceSaved {
  sequence: SequenceRow;
  version: SequenceVersionRow;
}

/**
 * On a started sequence, raising the daily limit or letting rules and journeys add people takes effect at once and is
 * in no version's print, so it is a manager's on screen: refused to a tool while the hold is on. Lowering and
 * switching off are anyone's.
 */
export async function updateSequence(db: Db, by: User, id: string, input: SequenceChange, now: Date = new Date()): Promise<Refused | SequenceSaved> {
  const name = input.name === undefined ? undefined : cleanName(input.name);
  if (refused(name)) return name;
  const description = input.description === undefined ? undefined : cleanDescription(input.description);
  if (refused(description)) return description;
  const dailyNew = input.dailyNew === undefined ? undefined : cleanDailyNew(input.dailyNew);
  if (refused(dailyNew)) return dailyNew;
  if (input.ruleEntries !== undefined && typeof input.ruleEntries !== "boolean") return { error: "Say true or false for whether a rule or a journey may add people." };
  if (input.timeZone !== undefined && !isZone(input.timeZone)) return { error: SEQUENCE_REFUSE.badZone };
  let definition: SequenceDefinition | undefined;
  if (input.definition !== undefined) {
    const read = readDefinition(input.definition);
    if ("error" in read) return read;
    definition = read.definition;
  }
  return db.transaction(async (tx) => {
    const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, id)).for("update").limit(1);
    if (!sequence) return { error: SEQUENCE_REFUSE.notFound };
    if (sequence.state === "archived") return { error: SEQUENCE_REFUSE.archived };
    const loosens = (dailyNew !== undefined && dailyNew > sequence.dailyNew) || (input.ruleEntries === true && !sequence.ruleEntries);
    if (loosens && sequence.state !== "draft") {
      if (by.kind !== "agent" && !canManage(by)) return { error: SEQUENCE_REFUSE.loosen };
      if (await mustAsk(tx, by, input.via ?? "tool")) return { error: SEQUENCE_REFUSE.loosenHold };
    }
    const versions = await tx
      .select()
      .from(sequenceVersions)
      .where(and(eq(sequenceVersions.sequenceId, id), inArray(sequenceVersions.state, ["draft", "waiting", "live"])))
      .for("update");
    let draft = versions.find((v) => v.state === "draft" || v.state === "waiting") ?? null;
    const live = versions.find((v) => v.state === "live") ?? null;
    const working = draft ?? live;
    if (!working) return { error: SEQUENCE_REFUSE.notFound };
    if (input.revision !== undefined && input.revision !== null && input.revision !== "" && Number(input.revision) !== working.revision) return { error: SEQUENCE_REFUSE.changed };
    // A change to either sends the ask back to a draft, so nobody starts it on settings they were not shown.
    const settingsMoved = (dailyNew !== undefined && dailyNew !== sequence.dailyNew) || (input.ruleEntries !== undefined && input.ruleEntries !== sequence.ruleEntries);
    if (!definition && settingsMoved && sequence.state === "draft" && draft?.state === "waiting") {
      [draft] = await tx
        .update(sequenceVersions)
        .set({ revision: draft.revision + 1, state: "draft", askedBy: null, askedAt: null, askNote: null, askedPrint: null })
        .where(eq(sequenceVersions.id, draft.id))
        .returning();
    }
    if (definition) {
      if (!draft) {
        const [{ max }] = (await tx.execute(sql`SELECT coalesce(max(number), 0)::int AS max FROM sequence_versions WHERE sequence_id = ${id}`)) as unknown as Array<{ max: number }>;
        [draft] = await tx
          .insert(sequenceVersions)
          .values({ id: newId("sqv"), sequenceId: id, number: max + 1, state: "draft", definition, fingerprint: versionPrint(definition), revision: working.revision + 1, createdAt: now })
          .returning();
      } else {
        [draft] = await tx
          .update(sequenceVersions)
          .set({ definition, fingerprint: versionPrint(definition), revision: draft.revision + 1, state: "draft", askedBy: null, askedAt: null, askNote: null, askedPrint: null })
          .where(eq(sequenceVersions.id, draft.id))
          .returning();
      }
    }
    const [row] = await tx
      .update(sequences)
      .set({
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(dailyNew !== undefined ? { dailyNew } : {}),
        ...(input.ruleEntries !== undefined ? { ruleEntries: input.ruleEntries as boolean } : {}),
        ...(input.timeZone !== undefined ? { timeZone: input.timeZone as string } : {}),
        updatedAt: now,
      })
      .where(eq(sequences.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_saved", targetType: "sequence", targetId: id, meta: { definition: definition !== undefined } });
    return { sequence: row!, version: (draft ?? working)! };
  });
}

/** Saved as the draft. Nothing picks a winner by itself. */
export async function keepOnlyVersion(db: Db, by: User, id: string, stepId: string, key: VariantKey, via: Via, now: Date = new Date()): Promise<Refused | SequenceSaved> {
  const s = await sequenceWithVersions(db, id);
  const working = s ? workingVersion(s) : null;
  if (!working) return { error: SEQUENCE_REFUSE.notFound };
  const kept = keepOnly(working.definition, stepId, key);
  if ("error" in kept) return kept;
  return updateSequence(db, by, id, { revision: working.revision, definition: kept, via }, now);
}

/** A never-started sequence is archived instead. */
export async function discardSequenceDraft(db: Db, by: User, id: string): Promise<Refused | { discarded: true }> {
  return db.transaction(async (tx) => {
    const [sequence] = await tx.select().from(sequences).where(eq(sequences.id, id)).for("update").limit(1);
    if (!sequence) return { error: SEQUENCE_REFUSE.notFound };
    const versions = await tx.select().from(sequenceVersions).where(eq(sequenceVersions.sequenceId, id)).for("update");
    const draft = versions.find((v) => v.state === "draft" || v.state === "waiting");
    if (!draft) return { error: SEQUENCE_REFUSE.discardNothing };
    if (!versions.some((v) => v.state === "live" || v.state === "retired")) return { error: SEQUENCE_REFUSE.discardFirst };
    // A version nobody was ever put on never sent anything: deleted outright.
    const [held] = await tx.select({ n: sql<number>`count(*)::int` }).from(enrolments).where(eq(enrolments.versionId, draft.id));
    if ((held?.n ?? 0) > 0) await tx.update(sequenceVersions).set({ state: "retired" }).where(eq(sequenceVersions.id, draft.id));
    else await tx.delete(sequenceVersions).where(eq(sequenceVersions.id, draft.id));
    await tx.update(sequences).set({ updatedAt: new Date() }).where(eq(sequences.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "outreach.sequence_saved", targetType: "sequence", targetId: id, meta: { discarded: true } });
    return { discarded: true as const };
  });
}
