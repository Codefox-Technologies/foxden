import { sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import { scorePreviews, type SegmentKind } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { places, type JourneyDefinition } from "@/lib/journeys/definition";
import { scopeOf } from "@/lib/audience/rules/scope";
import { awardRules } from "./engine";
import { bandIndex, scoreAt, stored, type Award } from "./fade";
import type { ScoreModel } from "./model";
import { fingerprintOf, scoringRows } from "./rules";

/**
 * It reads one snapshot and rolls its transaction back, so it writes and locks no live row and takes no scoring lock:
 * a person's own stop, points by hand and the scoring pass never wait on it.
 */

export const PREVIEW_KEPT_MS = 60 * 60_000;
const DAY = 86_400_000;
const PAGE = 2_000;
const SCORE_FIELDS = new Set(["score", "score_band", "top_interest"]);

export interface PreviewAnswer {
  rescore_days: number;
  version: number;
  people_scored: number;
  people_scored_now: number;
  changed_by_5: number;
  thresholds: Array<{ id: string; name: string; points: number; now: number; after: number; enter: number; leave: number }>;
  /** The rules that would give nobody points in the period (only when the past is scored). */
  rules_nobody: string[];
  journeys: Array<{ id: string; name: string; words: string }>;
  segments: Array<{ id: string; name: string; count: number; now: number }>;
}

class RolledBack extends Error {
  constructor() {
    super("preview rolled back");
  }
}

function readsScoreField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(readsScoreField);
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.field === "string" && SCORE_FIELDS.has(o.field)) return true;
    return Object.values(o).some(readsScoreField);
  }
  return false;
}

export function journeyReadsScore(def: JourneyDefinition): boolean {
  return def.trigger.kind === "score" || places(def).some((p) => p.step.kind === "wait_for" && p.step.until.kind === "score") || readsScoreField(def);
}

async function mainScores(tx: Tx): Promise<Map<string, number>> {
  const rows = await tx.execute<{ contact_id: string; value: string }>(sql`SELECT contact_id, value::text AS value FROM contact_scores WHERE score_key = 'main'`);
  return new Map([...rows].map((r) => [r.contact_id, Number(r.value)]));
}

/** With `shadow`, every score is kept in the scratch `score_preview_scores` too, for segments' counts. */
async function scoresAfter(tx: Tx, model: ScoreModel, from: string | null, now: Date, shadow: boolean): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const at = now.getTime();
  const fresh = from ? sql`OR EXISTS (SELECT 1 FROM score_preview_awards q WHERE q.contact_id = c.id)` : sql``;
  const kept = from ? sql`AND NOT (rule_id IS NOT NULL AND at >= ${from}::timestamptz)` : sql``;
  let after = "";
  for (;;) {
    const ids = [
      ...(await tx.execute<{ id: string }>(sql`
        SELECT c.id FROM contacts c WHERE c.id > ${after}
          AND (EXISTS (SELECT 1 FROM contact_scores s WHERE s.contact_id = c.id) OR EXISTS (SELECT 1 FROM point_awards p WHERE p.contact_id = c.id) ${fresh})
        ORDER BY c.id LIMIT ${PAGE}`)),
    ].map((r) => r.id);
    if (!ids.length) break;
    const list = JSON.stringify(ids);
    // In the order the rescore would give them: by time, a kept point before a new one at the same moment.
    const rows = await tx.execute<{ contact_id: string; group_id: string | null; points: number; ms: string }>(sql`
      SELECT contact_id, group_id, points, ms FROM (
        SELECT contact_id, group_id, points, at, id, 0 AS src, (extract(epoch FROM at) * 1000)::bigint::text AS ms FROM point_awards
        WHERE contact_id IN (SELECT value FROM json_array_elements_text(${list}::json)) ${kept}
        ${from ? sql`UNION ALL SELECT contact_id, group_id, points, at, id, 1, (extract(epoch FROM at) * 1000)::bigint::text FROM score_preview_awards WHERE contact_id IN (SELECT value FROM json_array_elements_text(${list}::json)) AND at >= ${from}::timestamptz` : sql``}
      ) x ORDER BY contact_id, at, src, id`);
    const byKey = new Map<string, Award[]>();
    for (const r of rows) {
      const point: Award = { points: Number(r.points), at: Number(r.ms) };
      for (const key of r.group_id ? ["main", r.group_id] : ["main"]) {
        const k = `${r.contact_id}|${key}`;
        (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(point);
      }
    }
    const shadowRows: Array<{ contact_id: string; score_key: string; value: number; band: string | null }> = [];
    for (const [k, points] of byKey) {
      const [contactId, scoreKey] = k.split("|") as [string, string];
      const value = stored(scoreAt(points, model, at));
      if (scoreKey === "main") out.set(contactId, value);
      if (shadow) {
        const i = bandIndex(model.thresholds, value);
        shadowRows.push({ contact_id: contactId, score_key: scoreKey, value, band: scoreKey === "main" && i >= 0 ? model.thresholds[i]!.id : null });
      }
    }
    if (shadowRows.length) {
      await tx.execute(sql`
        INSERT INTO score_preview_scores (contact_id, score_key, value, band)
        SELECT contact_id, score_key, value, band FROM json_to_recordset(${JSON.stringify(shadowRows)}::json) AS t(contact_id text, score_key text, value numeric, band text)`);
    }
    if (ids.length < PAGE) break;
    after = ids.at(-1)!;
  }
  return out;
}

async function journeysReading(tx: Tx, rescoring: boolean): Promise<PreviewAnswer["journeys"]> {
  const rows = await tx.execute<{ id: string; name: string; definition: JourneyDefinition }>(sql`
    SELECT j.id, j.name, v.definition FROM journeys j JOIN journey_versions v ON v.id = j.live_version_id WHERE j.state = 'live' ORDER BY j.name, j.id`);
  return [...rows]
    .filter((j) => journeyReadsScore(j.definition))
    .map((j) => ({
      id: j.id,
      name: j.name,
      words:
        j.definition.trigger.kind === "score"
          ? rescoring
            ? `${j.name} starts for nobody now: those a rescore carries over a threshold never start it; it starts as people cross from what they do next.`
            : `${j.name}: none now; it starts as people cross.`
          : `${j.name} reads the score in a condition or a wait: who goes which way follows these rules.`,
    }));
}

async function segmentsReading(tx: Tx, model: ScoreModel, now: Date): Promise<PreviewAnswer["segments"]> {
  const rows = await tx.execute<{ id: string; name: string; kind: SegmentKind; rules: unknown }>(sql`
    SELECT id, name, kind, rules FROM segments WHERE kind = 'dynamic' AND archived_at IS NULL ORDER BY name, id`);
  const out: PreviewAnswer["segments"] = [];
  for (const s of [...rows].filter((r) => readsScoreField(r.rules))) {
    const where = scopeOf(s, { now });
    if ("error" in where) continue;
    const [nowCount] = await tx.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM contacts c WHERE ${where}`);
    // The same rules read against the scores after the publish, and the draft's thresholds as the live ones.
    const [after] = await tx.execute<{ n: number }>(sql`
      WITH contact_scores AS (SELECT contact_id, score_key, value, band FROM score_preview_scores),
        score_models AS (SELECT 'live'::text AS state, ${JSON.stringify(model)}::jsonb AS model)
      SELECT count(*)::int AS n FROM contacts c WHERE ${where}`);
    out.push({ id: s.id, name: s.name, count: after?.n ?? 0, now: nowCount?.n ?? 0 });
  }
  return out;
}

async function workOut(tx: Tx, model: ScoreModel, version: number, rescoreDays: number, from: string | null, now: Date): Promise<PreviewAnswer> {
  const before = await mainScores(tx);
  let nobody: string[] = [];
  if (from) {
    // Seeded with the points kept that a rule's repeat reads ("once", "once per thing" at any time; the same day before
    // the period), then the engine's own statements.
    const ids = model.rules.map((r) => r.id);
    if (ids.length) {
      await tx.execute(sql`
        INSERT INTO score_preview_awards (contact_id, activity_id, model_version, rule_id, every, object_key, group_id, points, at, day)
        SELECT contact_id, activity_id, model_version, rule_id, every, object_key, group_id, points, at, day FROM point_awards
        WHERE rule_id IN ${ids} AND at < ${from}::timestamptz
          AND (every IN ('once', 'once_per_object') OR day >= (${from}::timestamptz AT TIME ZONE 'UTC')::date)`);
      await awardRules(tx, model, version, sql`a.at >= ${from}::timestamptz`, "score_preview_awards");
    }
    const given = new Set([...(await tx.execute<{ rule_id: string }>(sql`SELECT DISTINCT rule_id FROM score_preview_awards WHERE at >= ${from}::timestamptz AND rule_id IS NOT NULL`))].map((r) => r.rule_id));
    nobody = model.rules.filter((r) => !given.has(r.id)).map((r) => r.name);
  }
  const segmentRows = await tx.execute<{ rules: unknown }>(sql`SELECT rules FROM segments WHERE kind = 'dynamic' AND archived_at IS NULL`);
  const shadow = [...segmentRows].some((r) => readsScoreField(r.rules));
  const after = await scoresAfter(tx, model, from, now, shadow);
  const people = new Set([...before.keys(), ...after.keys()]);
  let moved = 0;
  for (const p of people) if (Math.abs((after.get(p) ?? 0) - (before.get(p) ?? 0)) >= 5) moved += 1;
  const thresholds = model.thresholds.map((t) => {
    let now_ = 0;
    let after_ = 0;
    let enter = 0;
    let leave = 0;
    for (const p of people) {
      const was = Math.round(before.get(p) ?? 0) >= t.points;
      const will = Math.round(after.get(p) ?? 0) >= t.points;
      if (was) now_ += 1;
      if (will) after_ += 1;
      if (will && !was) enter += 1;
      if (was && !will) leave += 1;
    }
    return { id: t.id, name: t.name, points: t.points, now: now_, after: after_, enter, leave };
  });
  return {
    rescore_days: rescoreDays,
    version,
    people_scored: [...after.values()].filter((v) => v !== 0).length,
    people_scored_now: [...before.values()].filter((v) => v !== 0).length,
    changed_by_5: moved,
    thresholds,
    rules_nobody: nobody,
    journeys: await journeysReading(tx, from !== null),
    segments: shadow ? await segmentsReading(tx, model, now) : [],
  };
}

/** Work out the draft's preview now (null when there is no draft), and keep it with the draft's fingerprint. */
export async function previewDraft(db: Db, rescoreDays: number, now: Date = new Date()): Promise<PreviewAnswer | null> {
  const { draft } = await scoringRows(db);
  if (!draft) return null;
  const model = draft.model;
  const from = rescoreDays > 0 ? new Date(now.getTime() - rescoreDays * DAY).toISOString() : null;
  let answer: PreviewAnswer | null = null;
  try {
    // One snapshot for every read, nothing live written or locked, and rolled back.
    await db.transaction(
      async (tx) => {
        // One preview at a time: two share the scratch tables' keys, and could each hold a key the other needs. A lock of the
        // previews' own, never the scoring lock, so nothing live waits on it.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.scoring.preview'))`);
        answer = await workOut(tx, model, draft.version, rescoreDays, from, now);
        throw new RolledBack();
      },
      { isolationLevel: "repeatable read" },
    );
  } catch (err) {
    if (!(err instanceof RolledBack)) throw err;
  }
  if (!answer) return null;
  await db
    .insert(scorePreviews)
    .values({ fingerprint: fingerprintOf(model, rescoreDays), madeAt: now, answer: answer as unknown as Record<string, unknown> })
    .onConflictDoUpdate({ target: scorePreviews.fingerprint, set: { madeAt: now, answer: answer as unknown as Record<string, unknown> } });
  return answer;
}

/** A kept preview of the draft and this rescore, made within the hour, or null. */
export async function keptPreview(db: Db, rescoreDays: number, now: Date = new Date()): Promise<PreviewAnswer | null> {
  const { draft } = await scoringRows(db);
  if (!draft) return null;
  const [row] = await db.execute<{ answer: PreviewAnswer; made_at: Date }>(sql`
    SELECT answer, made_at FROM score_previews WHERE fingerprint = ${fingerprintOf(draft.model, rescoreDays)} AND made_at > ${new Date(now.getTime() - PREVIEW_KEPT_MS).toISOString()}::timestamptz`);
  return row?.answer ?? null;
}

export async function askPreview(db: Db, rescoreDays: number, now: Date = new Date()): Promise<{ state: "ready"; preview: PreviewAnswer } | { state: "working" } | { state: "no_draft" }> {
  const { draft } = await scoringRows(db);
  if (!draft) return { state: "no_draft" };
  const kept = await keptPreview(db, rescoreDays, now);
  if (kept) return { state: "ready", preview: kept };
  const fp = fingerprintOf(draft.model, rescoreDays);
  await enqueueJob(db, "scoring.preview", { rescore_days: rescoreDays, fingerprint: fp }, { idempotencyKey: `scoring.preview:${fp}:${Math.floor(now.getTime() / PREVIEW_KEPT_MS)}` });
  return { state: "working" };
}

/** A draft changed since it was asked for is previewed as it is now. */
export async function runPreview(payload: Record<string, unknown>, db: Db = getDb(), now = new Date()): Promise<void> {
  const days = typeof payload.rescore_days === "number" ? payload.rescore_days : 0;
  await previewDraft(db, days, now);
}

export function previewWords(p: PreviewAnswer): string[] {
  const n = (k: number, one: string, many: string) => `${k.toLocaleString("en-GB")} ${k === 1 ? one : many}`;
  const lines: string[] = [];
  lines.push(
    p.rescore_days > 0
      ? `Scored from the last ${p.rescore_days} days: ${n(p.people_scored, "person gets", "people get")} a score (${p.people_scored_now.toLocaleString("en-GB")} have one now).`
      : `Scored from now on: ${n(p.people_scored, "person keeps", "people keep")} a score, worked out under the new version.`,
  );
  if (p.changed_by_5) lines.push(`${n(p.changed_by_5, "person's score moves", "people's scores move")} by 5 or more.`);
  for (const t of p.thresholds) lines.push(`${t.name} (${t.points}): ${t.after.toLocaleString("en-GB")} after, ${t.now.toLocaleString("en-GB")} now${t.enter ? `, ${t.enter.toLocaleString("en-GB")} enter` : ""}${t.leave ? `, ${t.leave.toLocaleString("en-GB")} leave` : ""}.`);
  if (p.journeys.length) for (const j of p.journeys) lines.push(j.words);
  else lines.push("No live journey reads the score yet.");
  // A preview kept before segments carried their count now reads as one without it.
  for (const s of p.segments ?? []) lines.push(`${s.name}: ${n(s.count, "person", "people")} after, ${(s.now ?? 0).toLocaleString("en-GB")} now.`);
  if (p.rules_nobody.length) lines.push(`Giving nobody points in the period: ${p.rules_nobody.join(", ")}.`);
  return lines;
}
