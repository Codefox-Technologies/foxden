import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { forms, guides, scoreModels, sequences, surveys, topics, trackedSites, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { remembersVisitors } from "./activity/available";
import { matchRefs } from "./activity/match";
import { EMPTY_MODEL, modelAdvice, readScoreModel, type PointRule, type ScoreModel } from "./model";
import { queueScoringOfPast } from "./rescore";
import { RULES_REFUSE } from "./words";

/**
 * A published version never changes. An agent, or any call through a tool while the hold is on, asks, and a person's
 * release publishes exactly the draft they saw (its fingerprint), or is refused once it changed. Turning scoring off
 * is never held.
 */

export type ScoreModelRow = typeof scoreModels.$inferSelect;
export const RESCORE_DAYS = [0, 7, 30, 90, 180, 365] as const;
export type RescoreDays = (typeof RESCORE_DAYS)[number];
export const defaultRescore = (hasLive: boolean): RescoreDays => (hasLive ? 0 : 90);
export const ASK_NOTE_MAX = 500;
export const SEND_BACK_MAX = 300;

const mint = (prefix: "spr" | "sgp" | "sth") => newId(prefix);

export function fingerprintOf(model: ScoreModel, rescoreDays: number): string {
  return createHash("sha256").update(stable({ model, rescore_days: rescoreDays })).digest("hex");
}

export async function scoringRows(dbx: DbOrTx): Promise<{ live: ScoreModelRow | null; draft: ScoreModelRow | null }> {
  const rows = await dbx.select().from(scoreModels).where(inArray(scoreModels.state, ["live", "draft"]));
  return { live: rows.find((r) => r.state === "live") ?? null, draft: rows.find((r) => r.state === "draft") ?? null };
}

export { liveModel, scoringOn } from "./live";

export interface Problems {
  fix: string[];
  advice: string[];
}

/**
 * A rule naming something archived or gone, or a site that no longer remembers visitors, stops a publish; a page rule
 * while no site remembers is advice.
 */
export async function checkScoreRules(dbx: DbOrTx, model: ScoreModel): Promise<Problems> {
  const fix: string[] = [];
  const advice = modelAdvice(model);
  const refs = model.rules.flatMap((r) => matchRefs(r.match).map((ref) => ({ rule: r, ...ref })));
  const ids = (what: string) => [...new Set(refs.filter((r) => r.what === what).map((r) => r.id))];
  const live = async (what: "form" | "guide" | "survey" | "topic") => {
    const want = ids(what);
    if (!want.length) return new Set<string>();
    const table = { form: forms, guide: guides, survey: surveys, topic: topics }[what];
    return new Set((await dbx.select({ id: table.id }).from(table).where(and(inArray(table.id, want), isNull(table.archivedAt)))).map((r) => r.id));
  };
  const [liveForms, liveGuides, liveSurveys, liveTopics] = await Promise.all([live("form"), live("guide"), live("survey"), live("topic")]);
  const siteIds = ids("site");
  const remembering = new Set(
    siteIds.length
      ? (await dbx.select({ id: trackedSites.id }).from(trackedSites).where(and(inArray(trackedSites.id, siteIds), isNull(trackedSites.archivedAt), eq(trackedSites.mode, "remember")))).map((r) => r.id)
      : [],
  );
  const sequenceIds = ids("sequence");
  const liveSequences = new Set(
    sequenceIds.length ? (await dbx.select({ id: sequences.id }).from(sequences).where(and(inArray(sequences.id, sequenceIds), ne(sequences.state, "archived")))).map((r) => r.id) : [],
  );
  const found = { form: liveForms, guide: liveGuides, survey: liveSurveys, topic: liveTopics, site: remembering, sequence: liveSequences } as const;
  for (const ref of refs) {
    if (ref.what === "campaign") continue;
    if (!found[ref.what].has(ref.id)) fix.push(RULES_REFUSE.gone(ref.rule.name, ref.what));
  }
  if (model.rules.some((r) => r.match.kind === "page_view" && !r.match.site_id) && !(await remembersVisitors(dbx))) advice.push(RULES_REFUSE.noRememberingSite);
  return { fix: [...new Set(fix)], advice };
}

async function lockedDraft(tx: Tx, by: User): Promise<ScoreModelRow> {
  const [draft] = await tx.select().from(scoreModels).where(eq(scoreModels.state, "draft")).for("update").limit(1);
  if (draft) return draft;
  const { live } = await scoringRows(tx);
  const [{ next }] = (await tx.execute(sql`SELECT coalesce(max(version), 0) + 1 AS next FROM score_models`)) as unknown as Array<{ next: number }>;
  const model = live ? live.model : EMPTY_MODEL;
  const [made] = await tx
    .insert(scoreModels)
    .values({ id: newId("smv"), version: Number(next), state: "draft", model, fingerprint: fingerprintOf(model, 0), revision: 0, createdBy: by.id, updatedBy: by.id })
    .returning();
  return made!;
}

export interface UpdateInput {
  model?: unknown;
  rule?: unknown;
  remove?: unknown;
  revision?: unknown;
}

export type DraftAnswer = { version: number; revision: number; model: ScoreModel; problems: Problems };

const reviseOf = (raw: unknown): number | null | undefined => (raw === undefined || raw === null || raw === "" ? undefined : typeof raw === "number" && Number.isInteger(raw) ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : null);

export async function updateScoreRules(db: Db, by: User, input: UpdateInput): Promise<Refused | DraftAnswer> {
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  const revision = reviseOf(input.revision);
  if (revision === null) return { error: RULES_REFUSE.revision };
  if (input.model === undefined && input.rule === undefined) return { error: RULES_REFUSE.what };
  return db.transaction(async (tx): Promise<Refused | DraftAnswer> => {
    const draft = await lockedDraft(tx, by);
    if (revision !== undefined && revision !== draft.revision) return { error: RULES_REFUSE.revision };
    let raw: unknown = input.model;
    if (input.model === undefined) {
      const rule = input.rule as Partial<PointRule> | null;
      if (!rule || typeof rule !== "object") return { error: RULES_REFUSE.what };
      const rules = [...draft.model.rules];
      const at = rule.id ? rules.findIndex((r) => r.id === rule.id) : -1;
      const remove = input.remove === true || input.remove === "true";
      if (remove) {
        if (at < 0) return { error: RULES_REFUSE.noRule };
        rules.splice(at, 1);
      } else if (rule.id && at < 0) return { error: RULES_REFUSE.noRule };
      else if (at >= 0) rules[at] = rule as PointRule;
      else rules.push(rule as PointRule);
      raw = { ...draft.model, rules };
    }
    const model = readScoreModel(raw, mint);
    if ("error" in model) return model;
    const now = new Date();
    const [saved] = await tx
      .update(scoreModels)
      .set({ model, fingerprint: fingerprintOf(model, draft.rescoreDays ?? 0), revision: draft.revision + 1, updatedBy: by.id, updatedAt: now })
      .where(eq(scoreModels.id, draft.id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "scoring.draft_changed", targetType: "score_rules", targetId: saved!.id, meta: { version: saved!.version, rules: model.rules.length, thresholds: model.thresholds.length } });
    return { version: saved!.version, revision: saved!.revision, model, problems: await checkScoreRules(tx, model) };
  });
}

export async function discardScoreDraft(db: Db, by: User, revision: unknown): Promise<Refused | { discarded: true }> {
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  const rev = reviseOf(revision);
  return db.transaction(async (tx): Promise<Refused | { discarded: true }> => {
    const [draft] = await tx.select().from(scoreModels).where(eq(scoreModels.state, "draft")).for("update").limit(1);
    if (!draft) return { error: RULES_REFUSE.noDraft };
    if (rev === null || (rev !== undefined && rev !== draft.revision)) return { error: RULES_REFUSE.revision };
    await tx.delete(scoreModels).where(eq(scoreModels.id, draft.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "scoring.draft_discarded", targetType: "score_rules", targetId: draft.id, meta: { version: draft.version } });
    return { discarded: true };
  });
}

const nameOf = async (dbx: DbOrTx, id: string) => (await dbx.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1))[0]?.name ?? "Someone";

async function goLive(tx: Tx, draft: ScoreModelRow, by: User, rescoreDays: RescoreDays): Promise<ScoreModelRow> {
  const { live } = await scoringRows(tx);
  if (live) await tx.update(scoreModels).set({ state: "old" }).where(eq(scoreModels.id, live.id));
  const now = new Date();
  const [row] = await tx
    .update(scoreModels)
    .set({ state: "live", rescoreDays, fingerprint: fingerprintOf(draft.model, rescoreDays), publishedBy: by.id, publishedAt: now, askedBy: null, askedAt: null, askNote: null, sentBackNote: null, updatedAt: now })
    .where(eq(scoreModels.id, draft.id))
    .returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "scoring.published", targetType: "score_rules", targetId: row!.id, meta: { version: row!.version, rescore_days: rescoreDays } });
  // A threshold renamed reaches Fennec for everyone it holds in it at the sender's next run, not with each person's
  // next move: what Fennec was sent of its name is forgotten.
  const renamed = (live?.model.thresholds ?? []).filter((t) => row!.model.thresholds.some((n) => n.id === t.id && n.name !== t.name)).map((t) => t.id);
  if (renamed.length) await tx.execute(sql`UPDATE contact_scores SET fennec_band = NULL WHERE score_key = 'main' AND fennec_sent_at IS NOT NULL AND band IN ${renamed}`);
  await queueScoringOfPast(tx, row!, live);
  return row!;
}

export interface PublishInput {
  rescore_days?: unknown;
  revision?: unknown;
  note?: unknown;
}

const rescoreOf = (raw: unknown, hasLive: boolean): RescoreDays | null => {
  if (raw === undefined || raw === null || raw === "") return defaultRescore(hasLive);
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : NaN;
  return (RESCORE_DAYS as readonly number[]).includes(n) ? (n as RescoreDays) : null;
};

export async function publishScoreRules(db: Db, by: User, input: PublishInput, via: Via): Promise<Refused | { published: number } | { asked: true; version: number; fingerprint: string }> {
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  const rev = reviseOf(input.revision);
  if (rev === null) return { error: RULES_REFUSE.revision };
  return db.transaction(async (tx): Promise<Refused | { published: number } | { asked: true; version: number; fingerprint: string }> => {
    const [draft] = await tx.select().from(scoreModels).where(eq(scoreModels.state, "draft")).for("update").limit(1);
    if (!draft) return { error: RULES_REFUSE.noDraft };
    if (rev !== undefined && rev !== draft.revision) return { error: RULES_REFUSE.revision };
    const { live } = await scoringRows(tx);
    const rescore = rescoreOf(input.rescore_days, !!live);
    if (rescore === null) return { error: RULES_REFUSE.rescore };
    const problems = await checkScoreRules(tx, draft.model);
    if (problems.fix.length) return { error: RULES_REFUSE.fixFirst(problems.fix[0]!) };
    if (await mustAsk(tx, by, via)) {
      const note = typeof input.note === "string" && input.note.trim() ? input.note.trim().slice(0, ASK_NOTE_MAX) : null;
      const fingerprint = fingerprintOf(draft.model, rescore);
      const now = new Date();
      await tx.update(scoreModels).set({ rescoreDays: rescore, fingerprint, askedBy: by.id, askedAt: now, askNote: note, sentBackNote: null, updatedAt: now }).where(eq(scoreModels.id, draft.id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "scoring.asked", targetType: "score_rules", targetId: draft.id, meta: { version: draft.version, rescore_days: rescore } });
      await tellManagers(tx, {
        topic: "asks",
        tone: "warning",
        title: `${await nameOf(tx, by.id)} asks to publish the score rules, version ${draft.version}`,
        body: "It changes who reaches each threshold, and so who a journey on the score starts for. It waits for you: release it, or send it back with a reason.",
        href: "/scores",
        groupKey: "score_rules",
      });
      return { asked: true, version: draft.version, fingerprint };
    }
    const row = await goLive(tx, draft, by, rescore);
    return { published: row.version };
  });
}

/** A manager, never an agent. */
export async function answerScoreAsk(db: Db, by: User, answer: { release: true; fingerprint: unknown } | { sendBack: unknown }): Promise<Refused | { published: number } | { sentBack: true }> {
  if (by.kind === "agent") return { error: RULES_REFUSE.personOnly };
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  const reason = "sendBack" in answer ? (typeof answer.sendBack === "string" ? answer.sendBack.trim() : "") : null;
  if (reason !== null && !reason) return { error: RULES_REFUSE.sayWhy };
  return db.transaction(async (tx): Promise<Refused | { published: number } | { sentBack: true }> => {
    const [draft] = await tx.select().from(scoreModels).where(eq(scoreModels.state, "draft")).for("update").limit(1);
    if (!draft || !draft.askedAt) return { error: RULES_REFUSE.noLongerWaiting };
    const asker = draft.askedBy;
    if (reason === null) {
      if (!("release" in answer) || answer.fingerprint !== fingerprintOf(draft.model, draft.rescoreDays ?? 0)) return { error: RULES_REFUSE.changed };
      const problems = await checkScoreRules(tx, draft.model);
      if (problems.fix.length) return { error: RULES_REFUSE.fixFirst(problems.fix[0]!) };
      const row = await goLive(tx, draft, by, (draft.rescoreDays ?? 0) as RescoreDays);
      await tellPerson(tx, asker, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} published your score rules, version ${row.version}`, href: "/scores", groupKey: "score_rules" }, by.id);
      return { published: row.version };
    }
    await tx.update(scoreModels).set({ askedBy: null, askedAt: null, askNote: null, sentBackNote: reason.slice(0, SEND_BACK_MAX), updatedAt: new Date() }).where(eq(scoreModels.id, draft.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "scoring.sent_back", targetType: "score_rules", targetId: draft.id, meta: { version: draft.version } });
    await tellPerson(tx, asker, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your score rules`, body: reason.slice(0, SEND_BACK_MAX), href: "/scores", groupKey: "score_rules" }, by.id);
    return { sentBack: true };
  });
}

/** A draft waiting keeps its changes, numbered after the new version. */
export async function turnScoringOff(db: Db, by: User): Promise<Refused | { version: number }> {
  if (!canManage(by)) return { error: RULES_REFUSE.manage };
  return db.transaction(async (tx): Promise<Refused | { version: number }> => {
    await tx.execute(sql`SELECT id FROM score_models WHERE state IN ('live', 'draft') FOR UPDATE`);
    const { live, draft } = await scoringRows(tx);
    if (!live || live.clear) return { error: RULES_REFUSE.alreadyOff };
    const [{ next }] = (await tx.execute(sql`SELECT coalesce(max(version), 0) + 1 AS next FROM score_models`)) as unknown as Array<{ next: number }>;
    const version = draft ? draft.version : Number(next);
    if (draft) await tx.update(scoreModels).set({ version: version + 1 }).where(eq(scoreModels.id, draft.id));
    const model: ScoreModel = { ...live.model, rules: [] };
    // Made as an old version (one draft at a time is the index's rule), then gone live as a draft would.
    const [off] = await tx
      .insert(scoreModels)
      .values({ id: newId("smv"), version, state: "old", model, fingerprint: fingerprintOf(model, 0), revision: 1, clear: true, createdBy: by.id, updatedBy: by.id })
      .returning();
    const row = await goLive(tx, off!, by, 0);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "scoring.turned_off", targetType: "score_rules", targetId: row.id, meta: { version } });
    return { version };
  });
}
