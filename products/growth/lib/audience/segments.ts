import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { formatDate } from "@codefox/shared/format/index.ts";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { campaigns, fennecStageNames, forms, goals, guides, segmentMembers, segments, surveys, topics, trackedSites, users, type SegmentKind } from "@/lib/db/schema";
import { pampasBandKind } from "@/lib/feedback/pampas-band";
import { liveModel } from "@/lib/scoring/live";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { MAILABILITY_JOINS, WHY_NOT_MAILABLE } from "./consent";
import { scopeOf, segmentScope, type SegmentRow } from "./rules/scope";
import { campaignIds, compileRules, describeRules, formIds, goalIds, leadStageKeys, pampasQuestionKeys, readRules, readsDeals, ruleLines, stageIds, surveyIds, topicIds, type RuleGroup, type RuleLine } from "./rules/tree";
import { DEALS_KEPT, DEALS_REFUSE, dealConditions, stageChoices, stageLookup, stageNameRows, type StageChoices } from "@/lib/journeys/stages";
import { stable } from "@/lib/campaigns/fingerprint";
import { mayReadRevenue } from "@/lib/revenue/revenue";
import { SEGMENT_LIMITS, SEGMENT_REFUSE } from "./rules/words";
import { APPROVED_STATES, campaignHolding } from "@/lib/campaigns/campaigns";
import { onlyCampaigns } from "@/lib/campaigns/only";
import type { NotMailable } from "./words";

/** A live (`dynamic`) segment is read afresh for every list and every send; its stored count is only a cache. */

export type { SegmentRow };

export interface SegmentInput {
  name?: unknown;
  description?: unknown;
  rules?: unknown;
}

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) return { error: SEGMENT_REFUSE.noName };
  if (name.length > SEGMENT_LIMITS.name) return { error: SEGMENT_REFUSE.name };
  return name;
}

function cleanDescription(raw: unknown): string | null | Refused {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text.length > SEGMENT_LIMITS.description) return { error: SEGMENT_REFUSE.description };
  return text || null;
}

/** jsonb keeps its own key order, so a stored tree is compared through this. */
const canonical = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

export async function topicNames(dbx: DbOrTx): Promise<((id: string) => string) & { kindOf: (id: string) => "recommend" | "rating" | null }> {
  const rows = await dbx.select({ id: topics.id, name: topics.name }).from(topics);
  const sent = await dbx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(isNotNull(campaigns.frozen));
  const made = await dbx.select({ id: forms.id, name: forms.name }).from(forms);
  const asked = await dbx.select({ id: surveys.id, name: surveys.name, kind: surveys.kind }).from(surveys);
  const aimed = await dbx.select({ id: goals.id, name: goals.name }).from(goals);
  const names = new Map([...rows, ...sent, ...made, ...asked, ...aimed].map((r) => [r.id, r.name]));
  for (const [id, name] of stageLookup(await stageNameRows(dbx))) names.set(id, name);
  const [named, sites, live] = await Promise.all([dbx.select({ id: guides.id, name: guides.name }).from(guides), dbx.select({ id: trackedSites.id, name: trackedSites.name }).from(trackedSites), liveModel(dbx)]);
  for (const r of [...named, ...sites, ...(live?.model.thresholds ?? []), ...(live?.model.groups ?? [])]) names.set(r.id, r.name);
  const longer = await dbx.select({ id: surveys.id, name: surveys.name, questions: surveys.pampasQuestions }).from(surveys).where(eq(surveys.kind, "pampas"));
  for (const s of longer) for (const q of s.questions) names.set(`${s.id}:${q.key}`, `${q.label} (${s.name})`);
  const kinds = new Map(asked.map((s) => [s.id, s.kind]));
  const lookup = (id: string) =>
    names.get(id) ??
    (id.startsWith("cmp_")
      ? "an email that is no longer here"
      : id.startsWith("frm_")
        ? "a form that is no longer here"
        : id.startsWith("svy_") && id.includes(":")
          ? "a survey question that is no longer here"
          : id.startsWith("svy_")
          ? "a survey that is no longer here"
          : id.startsWith("lead:")
            ? id.slice(5)
            : id.startsWith("top_")
              ? "a topic that is no longer here"
              : id.startsWith("gol_")
                ? "a goal that is no longer here"
              : id.startsWith("sth_")
                ? "a threshold the live score rules no longer have"
                : id.startsWith("sgp_")
                  ? "an interest group the live score rules no longer have"
                  : id.startsWith("gde_")
                    ? "a guide that is no longer here"
                    : id.startsWith("sit_")
                      ? "a site that is no longer tracked"
                      : "a stage Fennec has not named");
  // A choice and an open question have no band.
  const longerKinds = new Map(longer.map((s) => [s.id, pampasBandKind(s.questions)]));
  const scored = (kind: (typeof asked)[number]["kind"] | undefined) => (kind === "recommend" || kind === "rating" ? kind : null);
  return Object.assign(lookup, { kindOf: (id: string) => scored(kinds.get(id)) ?? longerKinds.get(id) ?? null });
}

export async function checkRules(dbx: DbOrTx, raw: unknown, by?: User, kept?: { rules: unknown; on: "save" | "preview" }): Promise<{ rules: RuleGroup } | Refused> {
  const read = readRules(raw);
  if ("error" in read) return read;
  // A field that reads Fennec's deals is named only by a person who may see revenue. A segment whose saved rules hold
  // one keeps them EXACTLY for anyone else, never reshaped around the condition.
  const keptDeals = kept ? dealConditions(kept.rules).size > 0 : false;
  if (by && (readsDeals(read.rules) || (keptDeals && kept?.on === "save"))) {
    const keptTree = keptDeals ? readRules(kept!.rules) : null;
    const same = keptTree !== null && !("error" in keptTree) && stable(keptTree.rules) === stable(read.rules);
    if (!same && !(await mayReadRevenue(dbx, by))) return { error: keptDeals && kept?.on === "save" ? DEALS_KEPT : DEALS_REFUSE };
  }
  const leadKeys = [...new Set(leadStageKeys(read.rules))];
  if (leadKeys.length) {
    const found = new Set((await dbx.select({ id: fennecStageNames.id }).from(fennecStageNames).where(and(eq(fennecStageNames.kind, "lead_stage"), inArray(fennecStageNames.id, leadKeys), isNull(fennecStageNames.goneAt)))).map((r) => r.id));
    const missing = leadKeys.find((k) => !found.has(k));
    if (missing !== undefined) return { error: `No Fennec lead stage has the key "${missing}": list_fennec_stages names them.` };
  }
  const stagesNamed = stageIds(read.rules);
  if (stagesNamed.length) {
    const found = new Set((await dbx.select({ id: fennecStageNames.id }).from(fennecStageNames).where(and(eq(fennecStageNames.kind, "deal_stage"), inArray(fennecStageNames.id, stagesNamed), isNull(fennecStageNames.goneAt)))).map((r) => r.id));
    const missing = stagesNamed.find((id) => !found.has(id));
    if (missing !== undefined) return { error: `No Fennec deal stage has the id "${missing}": list_fennec_stages names them.` };
  }
  const ids = topicIds(read.rules);
  if (ids.length) {
    const found = new Set((await dbx.select({ id: topics.id }).from(topics).where(inArray(topics.id, ids))).map((r) => r.id));
    const missing = ids.find((id) => !found.has(id));
    if (missing !== undefined) return { error: `No topic has the id "${missing}": list_topics, or the Topics page, names them.` };
  }
  const sentIds = campaignIds(read.rules);
  if (sentIds.length) {
    const found = new Set((await dbx.select({ id: campaigns.id }).from(campaigns).where(and(inArray(campaigns.id, sentIds), isNotNull(campaigns.frozen)))).map((r) => r.id));
    const missing = sentIds.find((id) => !found.has(id));
    if (missing !== undefined) return { error: `No email that has been sent has the id "${missing}": list_campaigns, or the Emails page, names them.` };
  }
  const formsNamed = formIds(read.rules);
  if (formsNamed.length) {
    const found = new Set((await dbx.select({ id: forms.id }).from(forms).where(inArray(forms.id, formsNamed))).map((r) => r.id));
    const missing = formsNamed.find((id) => !found.has(id));
    if (missing !== undefined) return { error: `No form has the id "${missing}": list_forms, or the Forms page, names them.` };
  }
  const surveysNamed = surveyIds(read.rules);
  if (surveysNamed.length) {
    const found = new Set((await dbx.select({ id: surveys.id }).from(surveys).where(inArray(surveys.id, surveysNamed))).map((r) => r.id));
    const missing = surveysNamed.find((id) => !found.has(id));
    if (missing !== undefined) return { error: `No survey has the id "${missing}": list_surveys, or the Surveys page, names them.` };
  }
  const asked = [...new Set(pampasQuestionKeys(read.rules))];
  if (asked.length) {
    const ids = [...new Set(asked.map((k) => k.slice(0, k.indexOf(":"))))];
    const rows = await dbx.select({ id: surveys.id, questions: surveys.pampasQuestions }).from(surveys).where(and(inArray(surveys.id, ids), eq(surveys.kind, "pampas")));
    const known = new Set(rows.flatMap((s) => s.questions.map((q) => `${s.id}:${q.key}`)));
    const missing = asked.find((k) => !known.has(k));
    if (missing !== undefined) return { error: `No longer survey has the question "${missing}": list_surveys names a Pampas survey's questions.` };
  }
  const goalsNamed = goalIds(read.rules);
  if (goalsNamed.length) {
    const found = new Set((await dbx.select({ id: goals.id }).from(goals).where(and(inArray(goals.id, goalsNamed), isNull(goals.archivedAt)))).map((r) => r.id));
    const missing = goalsNamed.find((id) => !found.has(id));
    if (missing !== undefined) return { error: `No live goal has the id "${missing}": list_goals, or Results, Website, Goals and events, names them.` };
  }
  return read;
}

async function countWhere(dbx: DbOrTx, where: SQL): Promise<number> {
  const [row] = (await dbx.execute(sql`SELECT count(*)::int AS n FROM contacts c WHERE ${where}`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

async function countNow(dbx: DbOrTx, row: Pick<SegmentRow, "id" | "kind" | "rules">): Promise<number | Refused> {
  if (row.kind === "frozen") return dbx.$count(segmentMembers, eq(segmentMembers.segmentId, row.id));
  const where = scopeOf(row);
  if ("error" in where) return where;
  return countWhere(dbx, where);
}

async function recount(dbx: DbOrTx, row: Pick<SegmentRow, "id" | "kind" | "rules">): Promise<{ count: number; countedAt: Date } | Refused> {
  const count = await countNow(dbx, row);
  if (typeof count !== "number") return count;
  const countedAt = new Date();
  await dbx.update(segments).set({ count, countedAt }).where(eq(segments.id, row.id));
  return { count, countedAt };
}

export interface SampleContact {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
}

async function sampleWhere(dbx: DbOrTx, where: SQL, limit: number = SEGMENT_LIMITS.sample): Promise<SampleContact[]> {
  const rows = (await dbx.execute(sql`
    SELECT c.id, c.email, c.first_name, c.last_name, c.company FROM contacts c
    WHERE ${where} ORDER BY c.created_at DESC, c.id DESC LIMIT ${limit}`)) as unknown as Array<Record<string, string | null>>;
  return rows.map((r) => ({ id: r.id!, email: r.email!, firstName: r.first_name ?? null, lastName: r.last_name ?? null, company: r.company ?? null }));
}

export async function previewSegment(dbx: DbOrTx, raw: unknown, by: User, opts: { segmentId?: string | null } = {}): Promise<Refused | { rules: RuleGroup; count: number; sample: SampleContact[]; sentence: string }> {
  // A field that reads Fennec's deals is counted only for a person who may see revenue, or as the saved rules of the
  // segment named, exactly.
  const [kept] = opts.segmentId ? await dbx.select({ rules: segments.rules }).from(segments).where(eq(segments.id, opts.segmentId)).limit(1) : [];
  const read = await checkRules(dbx, raw, by, kept ? { rules: kept.rules, on: "preview" } : undefined);
  if ("error" in read) return read;
  const where = compileRules(read.rules);
  const [count, sample, names] = await Promise.all([countWhere(dbx, where), sampleWhere(dbx, where), topicNames(dbx)]);
  return { rules: read.rules, count, sample, sentence: describeRules(read.rules, names) };
}

/** Null unless they hold a condition on Fennec's deals and the person may not see revenue. */
export async function rulesKeptFor(dbx: DbOrTx, segment: Pick<SegmentRow, "kind" | "rules">, viewer: User): Promise<{ why: string; lines: RuleLine } | null> {
  if (segment.kind === "frozen" || !segment.rules || dealConditions(segment.rules).size === 0 || (await mayReadRevenue(dbx, viewer))) return null;
  const read = readRules(segment.rules);
  if ("error" in read) return null;
  return { why: DEALS_KEPT, lines: ruleLines(read.rules, await topicNames(dbx)) };
}

export async function createSegment(db: Db, by: User, input: SegmentInput): Promise<Refused | { id: string; count: number }> {
  const name = cleanName(input.name);
  if (typeof name !== "string") return name;
  const description = cleanDescription(input.description);
  if (description && typeof description !== "string") return description;
  const read = await checkRules(db, input.rules, by);
  if ("error" in read) return read;
  try {
    return await db.transaction(async (tx) => {
      const id = newId("seg");
      await tx.insert(segments).values({ id, name, description, rules: read.rules, kind: "dynamic", createdBy: by.id });
      const counted = await recount(tx, { id, kind: "dynamic", rules: read.rules });
      if ("error" in counted) return counted;
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "segment.created", targetType: "segment", targetId: id, meta: { count: counted.count } });
      return { id, count: counted.count };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: SEGMENT_REFUSE.taken };
    throw err;
  }
}

/** Only what is given changes; rules only on a live one. */
export async function updateSegment(db: Db, by: User, id: string, input: SegmentInput): Promise<Refused | { id: string; changed: boolean; count: number }> {
  const patch: Partial<typeof segments.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (typeof name !== "string") return name;
    patch.name = name;
  }
  if (input.description !== undefined) {
    const description = cleanDescription(input.description);
    if (description && typeof description !== "string") return description;
    patch.description = description as string | null;
  }
  if (input.rules !== undefined) {
    const [was] = await db.select({ rules: segments.rules }).from(segments).where(eq(segments.id, id)).limit(1);
    const read = await checkRules(db, input.rules, by, was ? { rules: was.rules, on: "save" } : undefined);
    if ("error" in read) return read;
    patch.rules = read.rules;
  }
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.select().from(segments).where(eq(segments.id, id)).for("update").limit(1);
      if (!row) return { error: SEGMENT_REFUSE.notFound };
      if (row.archivedAt) return { error: SEGMENT_REFUSE.archived };
      const rulesChanged = patch.rules !== undefined && canonical(patch.rules) !== canonical(row.rules);
      if (rulesChanged && row.kind === "frozen") return { error: SEGMENT_REFUSE.frozenRules };
      // A campaign released (or asked for) keeps the rules it was approved with. A release reads this row under a share
      // lock (lib/campaigns/fingerprint.ts), so the two never cross.
      if (rulesChanged) {
        const holding = await campaignHolding(tx, { segmentId: id }, APPROVED_STATES);
        if (holding) return { error: SEGMENT_REFUSE.rulesHeld(holding.name) };
      }
      const changes = Object.entries(patch).filter(([k, v]) => canonical(row[k as keyof SegmentRow]) !== canonical(v));
      const next = { ...row, ...Object.fromEntries(changes) } as SegmentRow;
      if (changes.length > 0) {
        await tx.update(segments).set({ ...Object.fromEntries(changes), updatedAt: new Date() }).where(eq(segments.id, id));
        await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "segment.updated", targetType: "segment", targetId: id, meta: { rules: rulesChanged } });
      }
      const counted = await recount(tx, next);
      if ("error" in counted) return counted;
      return { id, changed: changes.length > 0, count: counted.count };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: SEGMENT_REFUSE.taken };
    throw err;
  }
}

/** Refused while a campaign uses it. */
export async function archiveSegment(db: Db, by: User, id: string): Promise<Refused | { id: string; archived: boolean }> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(segments).where(eq(segments.id, id)).for("update").limit(1);
    if (!row) return { error: SEGMENT_REFUSE.notFound };
    if (row.archivedAt) return { id, archived: false };
    const holding = await campaignHolding(tx, { segmentId: id });
    if (holding) return { error: SEGMENT_REFUSE.inUse(holding.name) };
    await tx.update(segments).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(segments.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "segment.archived", targetType: "segment", targetId: id });
    return { id, archived: true };
  });
}

/** A frozen one keeps its contacts. Refused while a segment in use has its name. */
export async function restoreSegment(db: Db, by: User, id: string): Promise<Refused | { id: string; restored: boolean }> {
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.select().from(segments).where(eq(segments.id, id)).for("update").limit(1);
      if (!row) return { error: SEGMENT_REFUSE.notFound };
      if (!row.archivedAt) return { id, restored: false };
      await tx.update(segments).set({ archivedAt: null, updatedAt: new Date() }).where(eq(segments.id, id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "segment.restored", targetType: "segment", targetId: id });
      return { id, restored: true };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: SEGMENT_REFUSE.restoreTaken };
    throw err;
  }
}

export const frozenName = (name: string, at = new Date()): string =>
  `${name.slice(0, SEGMENT_LIMITS.name - 22)}, frozen ${formatDate(at, { timeZone: "UTC" })}`;

/** Copied in one statement; an erased contact leaves it. */
export async function freezeSegment(db: Db, by: User, id: string, input: { name?: unknown } = {}): Promise<Refused | { id: string; name: string; count: number }> {
  try {
    return await db.transaction(async (tx) => {
      const [source] = await tx.select().from(segments).where(eq(segments.id, id)).limit(1);
      if (!source) return { error: SEGMENT_REFUSE.notFound };
      if (source.archivedAt) return { error: SEGMENT_REFUSE.archived };
      if (source.kind === "frozen") return { error: SEGMENT_REFUSE.freezeFrozen };
      const name = cleanName(input.name === undefined || input.name === "" ? frozenName(source.name) : input.name);
      if (typeof name !== "string") return name;
      const where = scopeOf(source);
      if ("error" in where) return where;
      const frozenId = newId("seg");
      await tx.insert(segments).values({
        id: frozenId,
        name,
        description: source.description,
        rules: source.rules,
        kind: "frozen",
        frozenFrom: source.id,
        createdBy: by.id,
      });
      const copied = (await tx.execute(sql`
        INSERT INTO segment_members (segment_id, contact_id) SELECT ${frozenId}, c.id FROM contacts c WHERE ${where}`)) as unknown as { count: number };
      const count = Number(copied.count);
      await tx.update(segments).set({ count, countedAt: new Date() }).where(eq(segments.id, frozenId));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "segment.frozen", targetType: "segment", targetId: frozenId, meta: { count, from: source.id } });
      return { id: frozenId, name, count };
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: SEGMENT_REFUSE.taken };
    throw err;
  }
}

export interface SegmentView {
  id: string;
  name: string;
  description: string | null;
  kind: SegmentKind;
  /** For a frozen segment, the rules it was frozen from. */
  rules: RuleGroup | null;
  sentence: string;
  count: number;
  countedAt: Date | null;
  frozenFrom: { id: string; name: string } | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
}

async function viewOf(dbx: DbOrTx, rows: SegmentRow[]): Promise<SegmentView[]> {
  const names = await topicNames(dbx);
  const from = rows.map((r) => r.frozenFrom).filter((x): x is string => Boolean(x));
  const makers = rows.map((r) => r.createdBy).filter((x): x is string => Boolean(x));
  const [sources, people] = await Promise.all([
    from.length ? dbx.select({ id: segments.id, name: segments.name }).from(segments).where(inArray(segments.id, from)) : [],
    makers.length ? dbx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, makers)) : [],
  ]);
  const sourceName = new Map(sources.map((s) => [s.id, s.name]));
  const personName = new Map(people.map((p) => [p.id, p.name]));
  return rows.map((r) => {
    const read = readRules(r.rules);
    const rules = "error" in read ? null : read.rules;
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      kind: r.kind,
      rules,
      sentence: rules ? describeRules(rules, names) : SEGMENT_REFUSE.unreadable,
      count: r.count,
      countedAt: r.countedAt,
      frozenFrom: r.frozenFrom ? { id: r.frozenFrom, name: sourceName.get(r.frozenFrom) ?? "a segment" } : null,
      createdBy: r.createdBy ? (personName.get(r.createdBy) ?? null) : null,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      archivedAt: r.archivedAt,
    };
  });
}

export async function listSegments(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<SegmentView[]> {
  const rows = await dbx
    .select()
    .from(segments)
    .where(opts.archived ? isNotNull(segments.archivedAt) : isNull(segments.archivedAt))
    .orderBy(desc(segments.updatedAt), desc(segments.id));
  return viewOf(dbx, rows);
}

/** One segment as stored, or null. */
export async function getSegment(dbx: DbOrTx, id: string): Promise<SegmentView | null> {
  const [row] = await dbx.select().from(segments).where(eq(segments.id, id)).limit(1);
  return row ? ((await viewOf(dbx, [row]))[0] ?? null) : null;
}

export async function openSegment(dbx: DbOrTx, id: string): Promise<SegmentView | null> {
  const [row] = await dbx.select().from(segments).where(eq(segments.id, id)).limit(1);
  if (!row) return null;
  if (!row.archivedAt) {
    const counted = await recount(dbx, row);
    if (!("error" in counted)) Object.assign(row, counted);
  }
  return (await viewOf(dbx, [row]))[0] ?? null;
}

export async function refreshSegmentCounts(db: Db): Promise<number> {
  const rows = await db.select().from(segments).where(isNull(segments.archivedAt));
  let counted = 0;
  for (const row of rows) {
    const done = await recount(db, row);
    if (!("error" in done)) counted++;
  }
  return counted;
}

export const SEGMENT_COUNTS_MS = 60 * 60 * 1000;

export async function enqueueSegmentCountsOnBoot(dbx: DbOrTx = getDb(), now = new Date()): Promise<void> {
  await enqueueChainOnBoot(dbx, "segments.refresh_counts", `segments.refresh_counts:boot:${now.toISOString().slice(0, 16)}`);
}

export async function runSegmentCounts(jobId: string, now = new Date()): Promise<number> {
  await enqueueNextRun(getDb(), "segments.refresh_counts", jobId, new Date(now.getTime() + SEGMENT_COUNTS_MS));
  return refreshSegmentCounts(getDb());
}

export interface AudienceRow {
  contactId: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  /** Null when it may be mailed. */
  why: NotMailable | null;
}

/** Keyset on the contact id; one row more than `limit`, to know whether another page follows. */
export function audiencePageSql(where: SQL, topicId: string, opts: { after?: string | null; limit: number; mailableOnly?: boolean }): SQL {
  return sql`
    SELECT c.id, c.email, c.first_name, c.last_name, ${WHY_NOT_MAILABLE} AS why
    FROM contacts c ${MAILABILITY_JOINS(topicId)}
    WHERE ${where}${opts.after ? sql` AND c.id > ${opts.after}` : sql``}${opts.mailableOnly ? sql` AND (${WHY_NOT_MAILABLE}) IS NULL` : sql``}
    ORDER BY c.id
    LIMIT ${opts.limit + 1}`;
}

/** `next` is the `after` of the following page, null on the last. A live segment is read afresh on every page. */
export async function segmentAudiencePage(
  dbx: DbOrTx,
  input: { segmentId: string; topicId: string; after?: string | null; limit?: number; mailableOnly?: boolean },
): Promise<Refused | { rows: AudienceRow[]; next: string | null }> {
  const scope = await segmentScope(dbx, input.segmentId);
  if ("error" in scope) return scope;
  const limit = clampLimit(input.limit, { fallback: 1000, max: 5000 });
  const rows = (await dbx.execute(audiencePageSql(scope.where, input.topicId, { after: input.after, limit, mailableOnly: input.mailableOnly }))) as unknown as Array<
    Record<string, string | null>
  >;
  const page = rows.slice(0, limit);
  return {
    rows: page.map((r) => ({ contactId: r.id!, email: r.email!, firstName: r.first_name ?? null, lastName: r.last_name ?? null, why: (r.why as NotMailable | null) ?? null })),
    next: rows.length > limit ? page.at(-1)!.id! : null,
  };
}

export async function builderChoices(
  dbx: DbOrTx,
  viewer: User,
): Promise<{ topics: Array<{ id: string; name: string }>; campaigns: Array<{ id: string; name: string }>; forms: Array<{ id: string; name: string }>; surveys: Array<{ id: string; name: string }>; goals: Array<{ id: string; name: string }>; actions: string[]; tags: string[]; keys: string[]; stages: StageChoices }> {
  const [aimed, done] = await Promise.all([
    dbx.select({ id: goals.id, name: goals.name }).from(goals).where(isNull(goals.archivedAt)).orderBy(goals.position),
    dbx.execute<{ name: string }>(sql`SELECT name FROM tracked_events GROUP BY name ORDER BY count(*) DESC, name LIMIT 200`),
  ]);
  const [live, sent, made, tags, keys, asked, stages] = await Promise.all([
    dbx.select({ id: topics.id, name: topics.name }).from(topics).where(isNull(topics.archivedAt)).orderBy(sql`lower(${topics.name})`),
    dbx.select({ id: campaigns.id, name: campaigns.name }).from(campaigns).where(and(isNotNull(campaigns.frozen), onlyCampaigns())).orderBy(desc(campaigns.startedAt)).limit(200),
    dbx.select({ id: forms.id, name: forms.name }).from(forms).orderBy(desc(forms.createdAt)).limit(200),
    dbx.execute(sql`SELECT t FROM contacts c, unnest(c.tags) t WHERE c.archived_at IS NULL GROUP BY t ORDER BY count(*) DESC, t LIMIT 200`),
    dbx.execute(sql`SELECT k FROM contacts c, jsonb_object_keys(c.attributes) k WHERE c.archived_at IS NULL GROUP BY k ORDER BY count(*) DESC, k LIMIT 200`),
    dbx.select({ id: surveys.id, name: surveys.name }).from(surveys).orderBy(desc(surveys.createdAt)).limit(200),
    // The deal stages only to a person who may see revenue; the lead stages read no deal.
    Promise.all([stageChoices(dbx), mayReadRevenue(dbx, viewer)]).then(([c, deals]) => (deals ? c : { stages: [], leadStages: c.leadStages })),
  ]);
  return {
    topics: live,
    campaigns: sent,
    forms: made,
    surveys: asked,
    goals: aimed,
    actions: [...done].map((r) => r.name),
    tags: (tags as unknown as Array<{ t: string }>).map((r) => r.t),
    keys: (keys as unknown as Array<{ k: string }>).map((r) => r.k),
    stages,
  };
}

export async function segmentChoices(dbx: DbOrTx): Promise<Array<{ id: string; name: string; count: number }>> {
  return dbx
    .select({ id: segments.id, name: segments.name, count: segments.count })
    .from(segments)
    .where(isNull(segments.archivedAt))
    .orderBy(sql`lower(${segments.name})`);
}
