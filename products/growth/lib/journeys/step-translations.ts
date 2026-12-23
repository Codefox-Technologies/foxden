import { and, asc, desc, eq, notInArray } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { journeyStepTranslations, journeys, journeyVersions, type StepTranslationState } from "@/lib/db/schema";
import { checkDocument, type EmailDocument } from "@/lib/design/document";
import { freezeConditions } from "@/lib/design/conditions-server";
import { readForSave } from "@/lib/design/templates";
import { newId } from "@/lib/ids";
import { footerWordsOf } from "@/lib/languages/footer";
import { holdLanguage, languagesNow } from "@/lib/languages/now";
import { sendDesignTest, type TestSent } from "@/lib/mail/test-send";
import { madeByTool, type Via } from "@/lib/outward/hold";
import { baseVersionOf, translationVersion } from "@/lib/campaigns/translations";
import { languageLabel } from "@/lib/languages/codes";
import { holdMentions, mentionIdsIn, withoutGoneQuotes } from "@/lib/listening/quotes-kept";
import { emailSteps, findStep, type JourneyDefinition } from "./definition";
import { journeyWithVersions, type JourneyRow, type VersionRow } from "./journeys";
import { JOURNEY_REFUSE } from "./words";

/**
 * A tool may write a translation, and its write takes a ready one back to draft: ready is a person's word. They
 * freeze at the journey's publish, and each carrier freezes those words when it starts, so each reader gets their own
 * language's email where one rode, else the base, never a word translated in flight.
 */

export const STEP_TRANSLATION_REFUSE = {
  notOn: (code: string) => `${languageLabel(code)} is not turned on. Turn it on on Settings, Writing (set_languages) first.`,
  base: "The journey is written in the default language: change the email step itself.",
  none: (code: string) => `This email step has no ${code} translation yet: set_journey_translation makes one.`,
  document: "The translation's email cannot be read: open it in the editor and save it again.",
  subject: "Give the translation a subject before you mark it ready.",
  readySubject: "A ready translation keeps its subject: write one, or take ready back first.",
  personOnly: "Only a person marks a translation ready, in its editor where they read it: ready is the word that says a person read it. Write it with set_journey_translation, then ask a person.",
  changed: "This translation changed since you opened it. Read it again before you mark it ready.",
  from: 'from is "copy" (the step\'s email and subject, to translate by hand).',
} as const;

export type StepTranslationRow = typeof journeyStepTranslations.$inferSelect;

export async function stepTranslationsOf(dbx: DbOrTx, versionId: string, stepId?: string): Promise<StepTranslationRow[]> {
  return dbx
    .select()
    .from(journeyStepTranslations)
    .where(stepId ? and(eq(journeyStepTranslations.journeyVersionId, versionId), eq(journeyStepTranslations.stepId, stepId)) : eq(journeyStepTranslations.journeyVersionId, versionId))
    .orderBy(asc(journeyStepTranslations.language));
}

async function languageOf(dbx: DbOrTx, raw: unknown): Promise<Refused | string> {
  const code = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const languages = await languagesNow(dbx);
  if (!languages.on.includes(code)) return { error: STEP_TRANSLATION_REFUSE.notOn(code || String(raw ?? "")) };
  if (code === languages.default) return { error: STEP_TRANSLATION_REFUSE.base };
  return code;
}

/**
 * A new draft carries the translations over, ready marks included: the words did not change, so the person's mark on
 * them stands until the words do.
 */
async function writableDraft(tx: Tx, journeyId: unknown, by: User): Promise<Refused | { journey: JourneyRow; version: VersionRow }> {
  const [journey] = await tx.select().from(journeys).where(eq(journeys.id, typeof journeyId === "string" ? journeyId : "")).for("update").limit(1);
  if (!journey) return { error: JOURNEY_REFUSE.notFound };
  if (journey.state === "archived") return { error: JOURNEY_REFUSE.archived };
  const versions = await tx.select().from(journeyVersions).where(eq(journeyVersions.journeyId, journey.id)).orderBy(desc(journeyVersions.number));
  const draft = versions.find((v) => v.state === "draft" || v.state === "waiting");
  const live = versions.find((v) => v.state === "live");
  if (draft) return { journey, version: draft };
  if (!live || !journey.startedAt) return { error: JOURNEY_REFUSE.notFound };
  const now = new Date();
  const [made] = await tx
    .insert(journeyVersions)
    .values({ id: newId("jvr"), journeyId: journey.id, number: (versions[0]?.number ?? 0) + 1, state: "draft", definition: live.definition, topicId: live.topicId, createdBy: by.id, updatedBy: by.id, createdAt: now, updatedAt: now })
    .returning();
  await tx.update(journeys).set({ draftVersionId: made!.id, updatedAt: now }).where(eq(journeys.id, journey.id));
  await carryStepTranslations(tx, live.id, made!.id, now);
  return { journey: { ...journey, draftVersionId: made!.id }, version: made! };
}

/**
 * Every way a draft is made from the live version carries its translations, ready marks included, or the next publish
 * would freeze none.
 */
export async function carryStepTranslations(tx: DbOrTx, fromVersionId: string, toVersionId: string, now: Date): Promise<void> {
  const carried = await tx.select().from(journeyStepTranslations).where(eq(journeyStepTranslations.journeyVersionId, fromVersionId));
  if (!carried.length) return;
  await tx
    .insert(journeyStepTranslations)
    .values(carried.map((r) => ({ ...r, id: newId("jst"), journeyVersionId: toVersionId, createdAt: now, updatedAt: now })))
    .onConflictDoNothing();
}

/** Each comes as a draft written by the copier, a forgotten author's quote left out. */
export async function copyStepTranslations(tx: Tx, fromVersionId: string, toVersionId: string, by: User, now: Date): Promise<void> {
  const rows = await tx.select().from(journeyStepTranslations).where(eq(journeyStepTranslations.journeyVersionId, fromVersionId));
  for (const r of rows) {
    await tx.insert(journeyStepTranslations).values({
      id: newId("jst"),
      journeyVersionId: toVersionId,
      stepId: r.stepId,
      language: r.language,
      subject: r.subject,
      document: await withoutGoneQuotes(tx, r.document),
      madeBy: by.id,
      updatedBy: by.id,
      createdAt: now,
      updatedAt: now,
    });
  }
}

/**
 * A saved draft keeps none for a step it no longer holds as an email, so no translation a screen cannot show keeps
 * its language on or rides into the next draft.
 */
export async function dropGoneStepTranslations(tx: DbOrTx, versionId: string, definition: JourneyDefinition): Promise<void> {
  const kept = emailSteps(definition).map((s) => s.id);
  await tx
    .delete(journeyStepTranslations)
    .where(and(eq(journeyStepTranslations.journeyVersionId, versionId), ...(kept.length ? [notInArray(journeyStepTranslations.stepId, kept)] : [])));
}

/**
 * The version moves with it: an ask drawn before is refused as changed under the lock, and one waiting for a person
 * goes back to draft.
 */
async function touched(tx: Tx, version: VersionRow, journey: JourneyRow, by: User, now: Date): Promise<void> {
  await tx
    .update(journeyVersions)
    .set({ ...(version.state === "waiting" ? { state: "draft" as const, askKind: null, askedBy: null, askedAt: null, askNote: null, askMove: null } : {}), revision: version.revision + 1, updatedBy: by.id, updatedAt: now })
    .where(eq(journeyVersions.id, version.id));
  await tx.update(journeys).set({ updatedBy: by.id, updatedAt: now }).where(eq(journeys.id, journey.id));
}

export interface SetStepTranslationInput {
  journeyId: unknown;
  stepId: unknown;
  language: unknown;
  subject?: unknown;
  document?: unknown;
  from?: unknown;
}

/**
 * A tool's write takes a ready translation back to draft. Writing on a started journey with no change yet starts the
 * change, which a person then publishes.
 */
export async function setStepTranslation(db: Db, by: User, input: SetStepTranslationInput, via: Via): Promise<Refused | StepTranslationRow> {
  const code = await languageOf(db, input.language);
  if (typeof code !== "string") return code;
  const stepId = typeof input.stepId === "string" ? input.stepId : "";
  const tool = madeByTool(by, via);
  return db.transaction(async (tx) => {
    // The mentions this write quotes, share-locked before the journey, the order a save and a Forget take. Read from an
    // unlocked copy.
    const unlocked = await tx
      .select({ document: journeyStepTranslations.document })
      .from(journeyStepTranslations)
      .innerJoin(journeyVersions, eq(journeyVersions.id, journeyStepTranslations.journeyVersionId))
      .where(and(eq(journeyVersions.journeyId, typeof input.journeyId === "string" ? input.journeyId : ""), eq(journeyStepTranslations.stepId, stepId), eq(journeyStepTranslations.language, code)));
    await holdMentions(tx, mentionIdsIn([input.document ?? null, ...unlocked.map((r) => r.document)]));
    const found = await writableDraft(tx, input.journeyId, by);
    if ("error" in found) return found;
    const { journey, version } = found;
    // The language held on while its translation is written: turned off meanwhile, it is refused.
    if (!(await holdLanguage(tx, code))) return { error: STEP_TRANSLATION_REFUSE.notOn(code) };
    const step = findStep(version.definition, stepId);
    if (!step || step.kind !== "email") return { error: JOURNEY_REFUSE.noEmailStep };
    const [have] = await tx.select().from(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, version.id), eq(journeyStepTranslations.stepId, stepId), eq(journeyStepTranslations.language, code))).for("update").limit(1);
    let document: EmailDocument | null = null;
    let subject: string | null = null;
    if (input.from !== undefined && input.from !== null && input.from !== "") {
      if (input.from !== "copy") return { error: STEP_TRANSLATION_REFUSE.from };
      document = step.document;
      subject = step.subject;
    } else if (!have) return { error: STEP_TRANSLATION_REFUSE.none(code) };
    if (input.document !== undefined) {
      const read = await readForSave(tx, by, input.document, have?.document ?? step.document);
      if ("error" in read) return read;
      document = read.document;
    }
    if (input.subject !== undefined) subject = typeof input.subject === "string" ? input.subject.trim().replace(/\s+/g, " ").slice(0, 200) : "";
    if ((input.document !== undefined || input.from === "copy") && !document) return { error: STEP_TRANSLATION_REFUSE.document };
    // A translation that stays ready keeps a subject: one blanked would be left out at the publish.
    if (!tool && have?.state === "ready" && subject !== null && !subject) return { error: STEP_TRANSLATION_REFUSE.readySubject };
    const now = new Date();
    const backToDraft = tool && have?.state === "ready" ? { state: "draft" as const, readiedBy: null, readiedAt: null } : {};
    // A person's own edit of a ready translation keeps it ready: they read it against the step's email as it is now.
    const readAgainst = !tool && have?.state === "ready" ? { baseVersion: baseVersionOf(step) } : {};
    let row: StepTranslationRow;
    if (have) {
      [row] = await tx
        .update(journeyStepTranslations)
        .set({ ...(document ? { document } : {}), ...(subject !== null ? { subject } : {}), ...backToDraft, ...readAgainst, ...(tool ? { madeByTool: true } : {}), updatedBy: by.id, updatedByTool: tool, updatedAt: now })
        .where(eq(journeyStepTranslations.id, have.id))
        .returning();
    } else {
      [row] = await tx
        .insert(journeyStepTranslations)
        .values({ id: newId("jst"), journeyVersionId: version.id, stepId, language: code, subject: subject ?? "", document: document ?? step.document, madeBy: by.id, madeByTool: tool, updatedBy: by.id, updatedByTool: tool, createdAt: now, updatedAt: now })
        .returning();
    }
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: have ? "journey.translation_changed" : "journey.translation_made", targetType: "journey", targetId: journey.id, meta: { language: code, step: step.label, ...(tool ? { by_tool: true } : {}), ...(backToDraft.state ? { back_to_draft: true } : {}) } });
    await touched(tx, version, journey, by, now);
    return row!;
  });
}

/**
 * Bound to what was read: the row's version as the editor was drawn, taken again under the row's lock; a translation
 * changed since is refused. A tool's call is refused.
 */
export async function setStepTranslationReady(db: Db, by: User, input: { journeyId: unknown; stepId: unknown; language: unknown; ready: unknown; version?: unknown }, via: Via): Promise<Refused | StepTranslationRow> {
  if (madeByTool(by, via) || by.kind === "agent") return { error: STEP_TRANSLATION_REFUSE.personOnly };
  const code = await languageOf(db, input.language);
  if (typeof code !== "string") return code;
  const stepId = typeof input.stepId === "string" ? input.stepId : "";
  const ready = input.ready === true;
  return db.transaction(async (tx) => {
    // Already as asked: nothing changes, and no change of a live journey is started for it. Read under the journey's
    // lock, as writableDraft takes it.
    const [locked] = await tx.select({ id: journeys.id }).from(journeys).where(eq(journeys.id, typeof input.journeyId === "string" ? input.journeyId : "")).for("update").limit(1);
    const working = locked ? await journeyWithVersions(tx, locked.id) : null;
    const workingVersion = working ? (working.draft ?? working.live) : null;
    if (workingVersion) {
      const [current] = await tx.select().from(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, workingVersion.id), eq(journeyStepTranslations.stepId, stepId), eq(journeyStepTranslations.language, code))).limit(1);
      if (current && (current.state === "ready") === ready) return current;
    }
    const found = await writableDraft(tx, input.journeyId, by);
    if ("error" in found) return found;
    const { journey, version } = found;
    const [have] = await tx.select().from(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, version.id), eq(journeyStepTranslations.stepId, stepId), eq(journeyStepTranslations.language, code))).for("update").limit(1);
    if (!have) return { error: STEP_TRANSLATION_REFUSE.none(code) };
    if (ready && translationVersion(have) !== input.version) return { error: STEP_TRANSLATION_REFUSE.changed };
    if (ready && !have.subject.trim()) return { error: STEP_TRANSLATION_REFUSE.subject };
    if (ready && !checkDocument(have.document).document) return { error: STEP_TRANSLATION_REFUSE.document };
    if ((have.state === "ready") === ready) return have;
    const step = findStep(version.definition, stepId);
    if (!step || step.kind !== "email") return { error: JOURNEY_REFUSE.noEmailStep };
    const now = new Date();
    const [row] = await tx
      .update(journeyStepTranslations)
      .set(ready ? { state: "ready" as StepTranslationState, readiedBy: by.id, readiedAt: now, baseVersion: baseVersionOf(step), updatedAt: now } : { state: "draft" as StepTranslationState, readiedBy: null, readiedAt: null, updatedAt: now })
      .where(eq(journeyStepTranslations.id, have.id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: ready ? "journey.translation_readied" : "journey.translation_unreadied", targetType: "journey", targetId: journey.id, meta: { language: code } });
    // What rides changed, so one waiting for a person goes back to draft.
    await touched(tx, version, journey, by, now);
    return row!;
  });
}

export async function removeStepTranslation(db: Db, by: User, input: { journeyId: unknown; stepId: unknown; language: unknown }): Promise<Refused | { removed: boolean }> {
  const code = typeof input.language === "string" ? input.language.trim().toLowerCase() : "";
  const stepId = typeof input.stepId === "string" ? input.stepId : "";
  const j = await journeyWithVersions(db, typeof input.journeyId === "string" ? input.journeyId : "");
  const working = j ? (j.draft ?? j.live) : null;
  if (j && working && !(await stepTranslationsOf(db, working.id, stepId)).some((r) => r.language === code)) return { removed: false };
  return db.transaction(async (tx) => {
    const found = await writableDraft(tx, input.journeyId, by);
    if ("error" in found) return found;
    const { journey, version } = found;
    const gone = await tx.delete(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, version.id), eq(journeyStepTranslations.stepId, stepId), eq(journeyStepTranslations.language, code))).returning({ id: journeyStepTranslations.id });
    if (gone.length) {
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "journey.translation_removed", targetType: "journey", targetId: journey.id, meta: { language: code } });
      await touched(tx, version, journey, by, new Date());
    }
    return { removed: gone.length > 0 };
  });
}

/** To the person asking and nobody else. */
export async function sendStepTranslationTest(db: Db, by: User, id: string, stepId: string, language: unknown, input: { document?: unknown; senderId?: string; show?: unknown; asContactId?: string } = {}): Promise<Refused | TestSent> {
  const j = await journeyWithVersions(db, id);
  if (!j) return { error: JOURNEY_REFUSE.notFound };
  const version = j.draft ?? j.live;
  const def: JourneyDefinition | null = version?.definition ?? null;
  const step = def ? findStep(def, stepId) : null;
  if (!def || !step || step.kind !== "email") return { error: JOURNEY_REFUSE.noEmailStep };
  const code = typeof language === "string" ? language.trim().toLowerCase() : "";
  const [row] = version ? await db.select().from(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, version.id), eq(journeyStepTranslations.stepId, stepId), eq(journeyStepTranslations.language, code))).limit(1) : [];
  if (!row) return { error: STEP_TRANSLATION_REFUSE.none(code || String(language ?? "")) };
  const sent = await sendDesignTest(db, by, {
    document: input.document ?? row.document,
    senderId: input.senderId ?? step.sender_id ?? def.sender_id ?? undefined,
    subject: row.subject || step.subject || step.label,
    ...(input.show !== undefined ? { show: input.show } : {}),
    ...(input.asContactId ? { asContactId: input.asContactId } : {}),
    footerWords: (await footerWordsOf(db, code)).words,
  });
  if (!("error" in sent)) await writeAudit(db, { actor: { type: "user", id: by.id }, action: "journey.test_sent", targetType: "journey", targetId: id, meta: { outcome: sent.outcome ?? null, language: code } });
  return sent;
}

/** Rows whose email no longer reads, or whose subject was left blank, are left out. Null when nothing rides. */
export async function frozenStepTranslations(tx: Tx, version: VersionRow, now: Date): Promise<Record<string, Record<string, { subject: string; document: EmailDocument }>> | null> {
  const rows = await tx.select().from(journeyStepTranslations).where(and(eq(journeyStepTranslations.journeyVersionId, version.id), eq(journeyStepTranslations.state, "ready"))).orderBy(asc(journeyStepTranslations.stepId), asc(journeyStepTranslations.language)).for("update");
  const out: Record<string, Record<string, { subject: string; document: EmailDocument }>> = {};
  for (const r of rows) {
    if (!r.subject.trim()) continue;
    const read = checkDocument(r.document).document;
    if (!read) continue;
    // A quote whose mention is no longer held never freezes (the backstop to a Forget's strip).
    (out[r.stepId] ??= {})[r.language] = { subject: r.subject, document: await freezeConditions(tx, await withoutGoneQuotes(tx, read), now) };
  }
  return Object.keys(out).length ? out : null;
}
