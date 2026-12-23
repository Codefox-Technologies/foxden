import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { journeys, journeyVersions, topics } from "@/lib/db/schema";
import { readForSave } from "@/lib/design/templates";
import type { Finding } from "@/lib/design/findings";
import { newId } from "@/lib/ids";
import { defaultSender, senderOf } from "@/lib/mail/senders";
import { sendDesignTest, type TestSent } from "@/lib/mail/test-send";
import { isZone } from "@/lib/time/zones";
import { checkDefinition, conditionsOf, emailSteps, findStep, JOURNEY_LIMITS, placeOf, places, readDefinition, type DefinitionProblem, type EmailStep, type JourneyDefinition, type Step } from "./definition";
import { keepPath } from "./edit";
import { journeyWithVersions, workingVersion, type JourneyRow, type VersionRow } from "./journeys";
import { isStarter, STARTER_WORDS, starterDefinition, type JourneyStarterId } from "./starters";
import { JOURNEY_COPY, JOURNEY_REFUSE } from "./words";
import { holdMentions, mentionIdsIn, withoutGoneQuotes } from "@/lib/listening/quotes-kept";
import { DEALS_KEPT_JOURNEY, DEALS_REFUSE, dealConditions } from "./stages";
import { stable } from "@/lib/campaigns/fingerprint";
import { TOPICS_RULE_COPY, topicsOffOnly } from "./topics-rule";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { starterThresholds } from "@/lib/scoring/journeys";
import { carryStepTranslations, copyStepTranslations, dropGoneStepTranslations } from "./step-translations";

/**
 * A started journey is changed through a draft; the live one runs on unchanged until a person publishes it. A screen
 * sends the revision it was drawn with and a stale save is refused; a tool may leave it out. A change to a version
 * that waits for a person sends the ask back to draft, so what a person releases is always what was asked.
 */

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: JOURNEY_REFUSE.nameEmpty };
  if (name.length > JOURNEY_LIMITS.name) return { error: JOURNEY_REFUSE.nameLong };
  return name;
}

function cleanDescription(raw: unknown): string | null | Refused {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length > JOURNEY_LIMITS.description) return { error: JOURNEY_REFUSE.descriptionLong };
  return text || null;
}

async function firstTopic(dbx: DbOrTx): Promise<string | null> {
  const [row] = await dbx.select({ id: topics.id }).from(topics).where(isNull(topics.archivedAt)).orderBy(topics.createdAt, topics.name).limit(1);
  return row?.id ?? null;
}

async function commonestTag(dbx: DbOrTx): Promise<string | undefined> {
  const [row] = (await dbx.execute(sql`
    SELECT tag FROM contacts c, unnest(c.tags) AS tag WHERE c.archived_at IS NULL
    GROUP BY tag ORDER BY count(*) DESC, tag LIMIT 1`)) as unknown as Array<{ tag: string }>;
  return row?.tag;
}

export interface Saved {
  journey: JourneyRow;
  version: VersionRow;
  problems: DefinitionProblem[];
  findings: Array<{ stepId: string; finding: Finding }>;
}

/** With no sender anywhere the draft is still made; Before it starts says what is missing. */
export async function createJourney(
  db: Db,
  by: User,
  input: { name?: unknown; starter?: unknown; topicId?: unknown; senderId?: unknown; timeZone?: unknown } = {},
  now: Date = new Date(),
): Promise<Refused | JourneyRow> {
  const asked = input.starter === undefined || input.starter === "" || input.starter === null ? "blank" : input.starter;
  if (!isStarter(asked)) return { error: JOURNEY_REFUSE.badStarter };
  const starter: JourneyStarterId = asked;
  let topicId: string | null;
  if (input.topicId !== undefined && input.topicId !== "" && input.topicId !== null) {
    const [t] = await db.select({ id: topics.id, archivedAt: topics.archivedAt }).from(topics).where(eq(topics.id, String(input.topicId))).limit(1);
    if (!t || t.archivedAt) return { error: JOURNEY_REFUSE.noTopic };
    topicId = t.id;
  } else topicId = await firstTopic(db);
  let senderId: string | null;
  if (input.senderId !== undefined && input.senderId !== "" && input.senderId !== null) {
    const s = await senderOf(db, String(input.senderId));
    if (!s || s.archivedAt) return { error: "No sender has that id: list_senders, or Settings, Sending, names them." };
    senderId = s.id;
  } else senderId = (await defaultSender(db))?.id ?? null;
  const zone = input.timeZone === undefined || input.timeZone === "" || input.timeZone === null ? "UTC" : input.timeZone;
  if (!isZone(zone)) return { error: JOURNEY_REFUSE.badZone };
  const name = cleanName(input.name === undefined || input.name === "" ? (starter === "blank" ? JOURNEY_COPY.untitled : STARTER_WORDS[starter].name) : input.name);
  if (refused(name)) return name;
  // The deal-stage starter reads Fennec's deals: only a person who may see revenue starts from it.
  if (starter === "deal_stage" && !(await mayReadRevenue(db, by))) return { error: DEALS_REFUSE };
  const raw = starterDefinition(starter, { topicId, senderId, timeZone: zone, tag: starter === "tag_drip" ? await commonestTag(db) : undefined, thresholds: await starterThresholds(db) });
  const read = readDefinition(raw);
  if ("error" in read) throw new Error(`a starter did not read: ${read.error}`);
  return db.transaction(async (tx) => {
    const journey = await insertJourney(tx, by, name, null, read.definition, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.created", targetType: "journey", targetId: journey.id, meta: { starter } });
    return journey;
  });
}

async function insertJourney(tx: Tx, by: User, name: string, description: string | null, def: JourneyDefinition, now: Date): Promise<JourneyRow> {
  const id = newId("jny");
  const versionId = newId("jvr");
  await tx.insert(journeys).values({ id, name, description, state: "draft", preparedByAgent: by.kind === "agent", createdBy: by.id, updatedBy: by.id, createdAt: now, updatedAt: now });
  await tx.insert(journeyVersions).values({ id: versionId, journeyId: id, number: 1, state: "draft", definition: def, topicId: def.topic_id, createdBy: by.id, updatedBy: by.id, createdAt: now, updatedAt: now });
  const [row] = await tx.update(journeys).set({ draftVersionId: versionId }).where(eq(journeys.id, id)).returning();
  return row!;
}

export async function duplicateJourney(db: DbOrTx, by: User, id: string, input: { name?: unknown } = {}, now: Date = new Date()): Promise<Refused | JourneyRow> {
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  const source = workingVersion(j);
  if (!source) return { error: JOURNEY_REFUSE.notFound };
  // A copy pointed at a topic of one's own would ask its deal condition of anyone, so only a person who may see revenue
  // copies a journey that reads Fennec's deals.
  if (dealConditions(source.definition).size > 0 && !(await mayReadRevenue(db, by))) return { error: DEALS_REFUSE };
  const name = cleanName(input.name === undefined || input.name === "" ? `Copy of ${j.journey.name}`.slice(0, JOURNEY_LIMITS.name) : input.name);
  if (refused(name)) return name;
  const copy = unfreeze(source.definition);
  return db.transaction(async (tx) => {
    // A forgotten author's quote never comes back with a copy; read under a share lock.
    for (const e of emailSteps(copy)) e.document = await withoutGoneQuotes(tx, e.document);
    const journey = await insertJourney(tx, by, name, j.journey.description, copy, now);
    // Its translations come as drafts: a person reads a copy again before it is ready.
    await copyStepTranslations(tx, source.id, journey.draftVersionId!, by, now);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.duplicated", targetType: "journey", targetId: journey.id, meta: { from: id } });
    return journey;
  });
}

/** A copy reads its segments as they are when it starts. */
function unfreeze(def: JourneyDefinition): JourneyDefinition {
  const copy = structuredClone(def);
  const thaw = (c: { kind: string; frozen?: unknown } | null | undefined) => {
    if (c && c.kind === "segment") c.frozen = null;
  };
  if (copy.trigger.kind === "matches") thaw(copy.trigger.condition);
  for (const p of places(copy)) if (p.step.kind === "branch") thaw(p.step.condition);
  thaw(copy.exit.when);
  thaw(copy.goal?.condition);
  return copy;
}

export interface DraftChange {
  revision?: unknown;
  name?: unknown;
  description?: unknown;
  definition?: unknown;
}

export async function updateJourney(db: Db, by: User, id: string, input: DraftChange, now: Date = new Date()): Promise<Refused | Saved> {
  const name = input.name === undefined ? undefined : cleanName(input.name);
  if (refused(name)) return name;
  const description = input.description === undefined ? undefined : cleanDescription(input.description);
  if (refused(description)) return description;
  const raw = input.definition;
  return saveDraft(db, by, id, { revision: input.revision, name, description, what: "definition" }, raw === undefined ? null : () => raw, now);
}

export interface EmailChange {
  revision?: unknown;
  subject?: unknown;
  preheader?: unknown;
  document?: unknown;
  senderId?: unknown;
  label?: unknown;
}

export async function updateJourneyEmail(db: Db, by: User, id: string, stepId: string, input: EmailChange, now: Date = new Date()): Promise<Refused | Saved> {
  return saveDraft(db, by, id, { revision: input.revision, what: "email" }, (def) => {
    const step = findStep(def, stepId);
    if (!step || step.kind !== "email") return { error: JOURNEY_REFUSE.noEmailStep };
    const copy = structuredClone(def) as JourneyDefinition;
    const target = findStep(copy, stepId) as EmailStep & { preheader?: unknown };
    if (input.subject !== undefined) target.subject = typeof input.subject === "string" ? input.subject : (input.subject as never);
    if (input.label !== undefined) target.label = typeof input.label === "string" ? input.label : (input.label as never);
    if (input.document !== undefined) target.document = input.document as never;
    if (input.preheader !== undefined) target.preheader = input.preheader;
    if (input.senderId !== undefined) target.sender_id = input.senderId === "" || input.senderId === null ? null : (input.senderId as never);
    return copy;
  }, now);
}

/** It only drafts: people at a step the change removes finish on their version as they started. */
export async function keepJourneyPath(db: Db, by: User, id: string, stepId: string, path: unknown, input: { revision?: unknown } = {}, now: Date = new Date()): Promise<Refused | Saved> {
  if (path !== "a" && path !== "b") return { error: JOURNEY_REFUSE.badPath };
  return saveDraft(db, by, id, { revision: input.revision, what: "path_kept" }, (def) => {
    const step = findStep(def, stepId);
    if (!step || step.kind !== "split") return { error: JOURNEY_REFUSE.noSplitStep };
    return keepPath(def, stepId, path);
  }, now);
}

async function saveDraft(
  db: Db,
  by: User,
  id: string,
  opts: { revision?: unknown; name?: string; description?: string | null; what: "definition" | "email" | "path_kept" },
  change: ((def: JourneyDefinition) => unknown) | null,
  now: Date,
): Promise<Refused | Saved> {
  return db.transaction(async (tx) => {
    // The mentions this save's emails quote, share-locked before the journey: a Forget takes them, then the journey, so
    // taking the journey first could deadlock. Read from an unlocked copy.
    const unlocked = await tx.select({ state: journeyVersions.state, definition: journeyVersions.definition }).from(journeyVersions).where(eq(journeyVersions.journeyId, id));
    const pre = unlocked.find((v) => v.state === "draft" || v.state === "waiting") ?? unlocked.find((v) => v.state === "live");
    if (pre) await holdMentions(tx, mentionIdsIn([pre.definition, change ? change(structuredClone(pre.definition)) : null]));
    const [journey] = await tx.select().from(journeys).where(eq(journeys.id, id)).for("update").limit(1);
    if (!journey) return { error: JOURNEY_REFUSE.notFound };
    if (journey.state === "archived") return { error: JOURNEY_REFUSE.archived };
    const versions = await tx.select().from(journeyVersions).where(eq(journeyVersions.journeyId, id)).orderBy(desc(journeyVersions.number));
    let draft = versions.find((v) => v.state === "draft" || v.state === "waiting") ?? null;
    const live = versions.find((v) => v.state === "live") ?? null;
    const base = draft ?? live;
    if (!base) return { error: JOURNEY_REFUSE.notFound };
    if (opts.revision !== undefined && opts.revision !== null && opts.revision !== "" && Number(opts.revision) !== base.revision) return { error: JOURNEY_REFUSE.stale };

    let definition = base.definition;
    let findings: Saved["findings"] = [];
    if (change) {
      const raw = change(structuredClone(base.definition));
      if (refused(raw)) return raw;
      const keep = (stepId: string) => {
        const s = findStep(base.definition, stepId);
        return s?.kind === "email" ? s.document : null;
      };
      const read = readDefinition(raw, { keep });
      if ("error" in read) return read;
      // A condition on Fennec's deals is added only by a person who may see revenue; one a permitted person put there, and
      // a deal-stage trigger, stay exactly as set and where they are for anyone else.
      const was = dealConditions(base.definition);
      const added = [...dealConditions(read.definition)].some((c) => !was.has(c));
      const kept = sameDealHeld(dealHeld(base.definition), dealHeld(read.definition));
      if ((added || !kept) && !(await mayReadRevenue(tx, by))) return { error: added ? DEALS_REFUSE : DEALS_KEPT_JOURNEY };
      // A Put on a topic step is refused while journeys may only take people off topics.
      const hadOn = new Set(places(base.definition).flatMap((p) => (p.step.kind === "topic_on" ? [p.step.id] : [])));
      if (places(read.definition).some((p) => p.step.kind === "topic_on" && !hadOn.has(p.step.id)) && (await topicsOffOnly(tx))) return { error: TOPICS_RULE_COPY.refuse };
      definition = read.definition;
      for (const e of emailSteps(definition)) {
        const saved = await readForSave(tx, by, e.document, keep(e.id));
        if (refused(saved)) return { error: `"${e.label}": ${saved.error}` };
        // A forgotten author's quote never comes back into a journey; read under a share lock.
        e.document = await withoutGoneQuotes(tx, saved.document);
        findings = findings.concat(saved.findings.filter((f) => f.level === "advice").map((finding) => ({ stepId: e.id, finding })));
      }
      if (definition.topic_id) {
        const [t] = await tx.select({ id: topics.id }).from(topics).where(eq(topics.id, definition.topic_id)).limit(1);
        if (!t) return { error: JOURNEY_REFUSE.noTopic };
      }
      if (journey.startedAt && definition.topic_id !== journey.topicId) return { error: JOURNEY_REFUSE.topicFixed };
    }

    if (change) {
      if (!draft) {
        const [made] = await tx
          .insert(journeyVersions)
          .values({ id: newId("jvr"), journeyId: id, number: (versions[0]?.number ?? 0) + 1, state: "draft", definition, topicId: definition.topic_id, createdBy: by.id, updatedBy: by.id, createdAt: now, updatedAt: now })
          .returning();
        draft = made!;
        await tx.update(journeys).set({ draftVersionId: draft.id }).where(eq(journeys.id, id));
        if (live) await carryStepTranslations(tx, live.id, draft.id, now);
      } else {
        const [updated] = await tx
          .update(journeyVersions)
          .set({
            definition,
            topicId: definition.topic_id,
            revision: draft.revision + 1,
            updatedBy: by.id,
            updatedAt: now,
            // A change to what waits for a person sends the ask back: what a person releases is what was asked.
            ...(draft.state === "waiting" ? { state: "draft" as const, askKind: null, askedBy: null, askedAt: null, askNote: null, askMove: null } : {}),
          })
          .where(eq(journeyVersions.id, draft.id))
          .returning();
        draft = updated!;
      }
      await dropGoneStepTranslations(tx, draft.id, definition);
    }
    const patch: Partial<typeof journeys.$inferInsert> = { updatedBy: by.id, updatedAt: now };
    if (opts.name !== undefined) patch.name = opts.name;
    if (opts.description !== undefined) patch.description = opts.description;
    const [row] = await tx.update(journeys).set(patch).where(eq(journeys.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.updated", targetType: "journey", targetId: id, meta: { what: change ? opts.what : "details" } });
    return { journey: row!, version: draft ?? base, problems: checkDefinition(definition), findings };
  });
}

/**
 * Never one that waits for a person (a manager sends it back first), and never a journey that never started (its
 * draft is all it is: archive it).
 */
export async function discardDraft(db: Db, by: User, id: string, now: Date = new Date()): Promise<Refused | { discarded: true }> {
  return db.transaction(async (tx) => {
    const [journey] = await tx.select().from(journeys).where(eq(journeys.id, id)).for("update").limit(1);
    if (!journey) return { error: JOURNEY_REFUSE.notFound };
    if (journey.state === "archived") return { error: JOURNEY_REFUSE.archived };
    if (!journey.startedAt) return { error: JOURNEY_REFUSE.neverStarted };
    const [draft] = await tx.select().from(journeyVersions).where(and(eq(journeyVersions.journeyId, id), sql`${journeyVersions.state} IN ('draft', 'waiting')`)).limit(1);
    if (!draft) return { error: JOURNEY_REFUSE.noDraft };
    if (draft.state === "waiting") return { error: JOURNEY_REFUSE.draftWaiting };
    await tx.update(journeys).set({ draftVersionId: null, updatedBy: by.id, updatedAt: now }).where(eq(journeys.id, id));
    await tx.delete(journeyVersions).where(eq(journeyVersions.id, draft.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.draft_discarded", targetType: "journey", targetId: id });
    return { discarded: true };
  });
}

/** To the person asking and nobody else, under the per-person test cap. */
export async function sendJourneyEmailTest(db: Db, by: User, id: string, stepId: string, input: { document?: unknown; senderId?: string; show?: unknown; asContactId?: string } = {}): Promise<Refused | TestSent> {
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  const def = workingVersion(j)?.definition;
  const step: Step | null = def ? findStep(def, stepId) : null;
  if (!def || !step || step.kind !== "email") return { error: JOURNEY_REFUSE.noEmailStep };
  const sent = await sendDesignTest(db, by, {
    document: input.document ?? step.document,
    senderId: input.senderId ?? step.sender_id ?? def.sender_id ?? undefined,
    subject: step.subject || step.label,
    ...(input.show !== undefined ? { show: input.show } : {}),
    ...(input.asContactId ? { asContactId: input.asContactId } : {}),
  });
  if (!refused(sent)) await writeAudit(db, { actor: { type: "user", id: by.id }, action: "journey.test_sent", targetType: "journey", targetId: id, meta: { outcome: sent.outcome ?? null } });
  return sent;
}


/** Keyed by its place, with all that sits there as stable text: a trigger's `who` and stages too. */
function dealHeld(def: JourneyDefinition): Map<string, string> {
  const out = new Map<string, string>();
  if (def.trigger.kind === "deal_stage") out.set("trigger", stable(def.trigger));
  for (const c of conditionsOf(def)) {
    if (dealConditions(c.condition).size === 0) continue;
    let where: string = c.where;
    if (c.stepId) {
      const path: string[] = [];
      for (let p = placeOf(def, c.stepId); p; p = p.parent) path.unshift(p.parent ? `${p.parent.step.id}.${p.lane}>${p.step.id}` : p.step.id);
      where = `branch:${path.join("/")}`;
    }
    out.set(where, stable(c.condition));
  }
  return out;
}
const sameDealHeld = (a: Map<string, string>, b: Map<string, string>): boolean => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);
