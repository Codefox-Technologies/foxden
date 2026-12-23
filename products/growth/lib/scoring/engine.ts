import { sql, type SQL } from "drizzle-orm";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { matchObject, matchSql } from "./activity/sql";
import { bandIndex, passed, scoreAt, stored, type Award } from "./fade";
import type { PointRule, ScoreModel } from "./model";
import { liveModel } from "./live";

/**
 * `awardRules` never gives points twice on a re-read: the repeat rules are held by unique indexes (`once`,
 * `once_per_object`, `day`) or a count over the day (`time`). `scoringPass` runs under the scoring lock a rescore
 * also takes.
 */

export const SCORE_PAGE = 5_000;
const OVERLAP_MS = 10 * 60_000;
const EXACT = (column: SQL) => sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** Held by everything that writes points: the scoring pass, the rescore, a person's points by hand. */
const LOCK = sql`pg_try_advisory_xact_lock(hashtext('growth.scoring'))`;

export async function scoringLock(tx: Tx): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`SELECT ${LOCK} AS ok`);
  return row?.ok === true;
}

const OBJECT_KEY = sql`CASE a.kind WHEN 'page_view' THEN coalesce(a.key, '') || coalesce(a.value, '') WHEN 'site_event' THEN coalesce(a.key, '') ELSE coalesce(a.object_id, '') END`;

function datesSql(rule: PointRule, zone: string): SQL {
  const parts: SQL[] = [];
  if (rule.from) parts.push(sql`a.at >= ${rule.from}::date::timestamp AT TIME ZONE ${zone}`);
  if (rule.until) parts.push(sql`a.at < (${rule.until}::date + 1)::timestamp AT TIME ZONE ${zone}`);
  return parts.length ? sql.join(parts, sql` AND `) : sql`TRUE`;
}

/** Fennec's business time zone when it is one, else UTC. */
async function datesZone(tx: Tx, model: ScoreModel): Promise<string> {
  if (!model.rules.some((r) => r.from || r.until)) return "UTC";
  const [row] = await tx.execute<{ tz: string | null }>(sql`SELECT time_zone AS tz FROM fennec_deals_state WHERE id = 1`);
  if (!row?.tz) return "UTC";
  try {
    // Fennec may name a zone this platform does not know.
    new Intl.DateTimeFormat("en", { timeZone: row.tz });
    return row.tz;
  } catch {
    return "UTC";
  }
}

export interface Given {
  contactId: string;
  live: boolean;
}

/**
 * The preview's scratch copy has the same columns and unique indexes, so the same statements give the same points
 * without touching a live row.
 */
export type AwardsTable = "point_awards" | "score_preview_awards";

async function awardRule(tx: Tx, rule: PointRule, version: number, scope: SQL, zone: string, table: AwardsTable): Promise<Given[]> {
  const every = rule.repeat.every;
  const cap = rule.repeat.every === "time" ? rule.repeat.per_day : null;
  const into = sql.raw(table);
  const rows = await tx.execute<{ contact_id: string; live: boolean }>(sql`
    WITH cand AS (
      SELECT a.id, a.contact_id, a.at, (a.at AT TIME ZONE 'UTC')::date AS day, ${OBJECT_KEY} AS object_key
      FROM contact_activity a
      WHERE ${scope} AND ${matchSql(rule.match)} AND ${datesSql(rule, zone)}
        AND NOT EXISTS (SELECT 1 FROM score_objections o WHERE o.contact_id = a.contact_id)
        AND NOT EXISTS (SELECT 1 FROM ${into} p WHERE p.rule_id = ${rule.id} AND p.activity_id = a.id)
    ), ranked AS (
      SELECT c.*, row_number() OVER (PARTITION BY c.contact_id, c.day ORDER BY c.at, c.id) AS n,
        ${cap === null ? sql`0` : sql`(SELECT count(*) FROM ${into} p WHERE p.rule_id = ${rule.id} AND p.contact_id = c.contact_id AND p.day = c.day)`} AS had
      FROM cand c
    ), ins AS (
      INSERT INTO ${into} (contact_id, activity_id, model_version, rule_id, every, object_key, group_id, points, at, day)
      SELECT contact_id, id, ${version}, ${rule.id}, ${every}, object_key, ${rule.group_id}, ${rule.points}, at, day FROM ranked
      WHERE ${cap === null ? sql`TRUE` : sql`had + n <= ${cap}`}
      ORDER BY at, id
      ON CONFLICT DO NOTHING
      RETURNING contact_id, activity_id
    )
    SELECT ins.contact_id, a.live FROM ins JOIN contact_activity a ON a.id = ins.activity_id`);
  return [...rows].map((r) => ({ contactId: r.contact_id, live: r.live }));
}

export async function awardRules(tx: Tx, model: ScoreModel, version: number, scope: SQL, table: AwardsTable = "point_awards"): Promise<Map<string, boolean>> {
  const got = new Map<string, boolean>();
  const zone = await datesZone(tx, model);
  // Only the rules that could match what the scope holds: one look at its kinds and things, then a statement for each
  // such rule, not one for every rule.
  const held = await tx.execute<{ kind: string; object_id: string | null }>(sql`SELECT DISTINCT a.kind, a.object_id FROM contact_activity a WHERE ${scope}`);
  const kinds = new Set([...held].map((h) => h.kind));
  const things = new Set([...held].map((h) => `${h.kind}|${h.object_id ?? ""}`));
  const could = model.rules.filter((r) => {
    const thing = matchObject(r.match);
    return thing === null ? kinds.has(r.match.kind) : things.has(`${r.match.kind}|${thing}`);
  });
  for (const rule of could) {
    for (const g of await awardRule(tx, rule, version, scope, zone, table)) got.set(g.contactId, (got.get(g.contactId) ?? false) || g.live);
  }
  // A person's no wins a race with these statements: one whose objection committed while an insert waited on their row
  // has that award taken back here, by a statement that sees the objection.
  if (got.size) {
    const taken = await tx.execute<{ contact_id: string }>(sql`DELETE FROM ${sql.raw(table)} p USING score_objections o WHERE p.contact_id = o.contact_id RETURNING p.contact_id`);
    for (const t of taken) got.delete(t.contact_id);
  }
  return got;
}

const J = (rows: unknown) => JSON.stringify(rows);

/**
 * Owes Fennec a clear for each main score it was sent, in the same statement. Fennec ignores a clear for a score it
 * does not hold.
 */
export async function deleteScores(tx: DbOrTx, where: SQL): Promise<void> {
  await tx.execute(sql`
    WITH gone AS (DELETE FROM contact_scores s WHERE ${where} RETURNING s.contact_id, s.score_key, s.fennec_sent_at)
    INSERT INTO fennec_score_clears (fennec_contact_id)
    SELECT DISTINCT c.fennec_contact_id FROM gone g JOIN contacts c ON c.id = g.contact_id
    WHERE g.score_key = 'main' AND g.fennec_sent_at IS NOT NULL AND c.fennec_contact_id IS NOT NULL
    ON CONFLICT (fennec_contact_id) DO UPDATE SET queued_at = now()`);
}

/**
 * `quiet(id)`: the person's crossings are quiet, since nobody did anything (a rescore, points went). `byTool`: points
 * a tool added made them.
 */
export async function recompute(tx: DbOrTx, ids: readonly string[], model: ScoreModel, version: number, now: Date, quiet: (contactId: string) => boolean, byTool = false): Promise<number> {
  if (!ids.length) return 0;
  const list = J([...new Set(ids)]);
  const [awards, rows] = await Promise.all([
    tx.execute<{ contact_id: string; group_id: string | null; points: number; ms: string }>(sql`
      SELECT contact_id, group_id, points, (extract(epoch FROM at) * 1000)::bigint::text AS ms FROM point_awards
      WHERE contact_id IN (SELECT value FROM json_array_elements_text(${list}::json)) ORDER BY contact_id, at, id`),
    tx.execute<{ contact_id: string; score_key: string; value: string; band: string | null; band_since: string | null }>(sql`
      SELECT contact_id, score_key, value::text AS value, band, ${EXACT(sql`band_since`)} AS band_since FROM contact_scores
      WHERE contact_id IN (SELECT value FROM json_array_elements_text(${list}::json))`),
  ]);
  const byKey = new Map<string, Award[]>();
  for (const a of awards) {
    const point: Award = { points: Number(a.points), at: Number(a.ms) };
    for (const key of a.group_id ? ["main", a.group_id] : ["main"]) {
      const k = `${a.contact_id}|${key}`;
      (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(point);
    }
  }
  const was = new Map([...rows].map((r) => [`${r.contact_id}|${r.score_key}`, r]));
  const at = now.getTime();
  const nowIso = now.toISOString();
  const write: Array<{ contact_id: string; score_key: string; value: number; band: string | null; band_since: string | null }> = [];
  const gone: Array<{ contact_id: string; score_key: string }> = [];
  const crossings: Array<{ contact_id: string; score_key: string; threshold_id: string; direction: "up" | "down"; quiet: boolean }> = [];
  const keys = new Set([...byKey.keys(), ...was.keys()]);
  let changed = 0;
  for (const k of keys) {
    const [contactId, scoreKey] = k.split("|") as [string, string];
    const before = was.get(k);
    const points = byKey.get(k);
    const value = points ? stored(scoreAt(points, model, at)) : 0;
    const oldValue = before ? Number(before.value) : 0;
    const oldIdx = before?.band ? model.thresholds.findIndex((t) => t.id === before.band) : -1;
    const from = before?.band && oldIdx < 0 ? bandIndex(model.thresholds, oldValue) : oldIdx;
    const to = bandIndex(model.thresholds, value);
    for (const p of passed(model.thresholds, from, to)) crossings.push({ contact_id: contactId, score_key: scoreKey, threshold_id: p.threshold.id, direction: p.direction, quiet: quiet(contactId) });
    const band = to >= 0 ? model.thresholds[to]!.id : null;
    if (!points) {
      if (before) {
        gone.push({ contact_id: contactId, score_key: scoreKey });
        changed += 1;
      }
      continue;
    }
    if (!before || oldValue !== value || before.band !== band) changed += 1;
    write.push({ contact_id: contactId, score_key: scoreKey, value, band, band_since: before && before.band === band ? before.band_since : band ? nowIso : null });
  }
  if (write.length) {
    await tx.execute(sql`
      INSERT INTO contact_scores (contact_id, score_key, value, as_of, band, band_since, changed_at, model_version)
      SELECT contact_id, score_key, value, ${nowIso}::timestamptz, band, band_since::timestamptz, ${nowIso}::timestamptz, ${version}
      FROM json_to_recordset(${J(write)}::json) AS t(contact_id text, score_key text, value numeric, band text, band_since text)
      WHERE EXISTS (SELECT 1 FROM contacts c WHERE c.id = t.contact_id)
      ON CONFLICT (contact_id, score_key) DO UPDATE SET value = EXCLUDED.value, as_of = EXCLUDED.as_of, band = EXCLUDED.band, band_since = EXCLUDED.band_since,
        changed_at = CASE WHEN contact_scores.value IS DISTINCT FROM EXCLUDED.value OR contact_scores.band IS DISTINCT FROM EXCLUDED.band THEN EXCLUDED.changed_at ELSE contact_scores.changed_at END,
        model_version = EXCLUDED.model_version`);
  }
  if (gone.length) {
    await deleteScores(tx, sql`(s.contact_id, s.score_key) IN (SELECT t.contact_id, t.score_key FROM json_to_recordset(${J(gone)}::json) AS t(contact_id text, score_key text))`);
  }
  if (crossings.length) {
    // A crossing is a tool's while the contact's latest change is a tool's: a tool's points that left them short, carried
    // over by their own next view, are held as a `matches` journey holds them.
    await tx.execute(sql`
      INSERT INTO score_crossings (contact_id, score_key, threshold_id, direction, at, quiet, model_version, by_tool)
      SELECT t.contact_id, t.score_key, t.threshold_id, t.direction, ${nowIso}::timestamptz, t.quiet, ${version}, ${byTool} OR c.changed_by_tool
      FROM json_to_recordset(${J(crossings)}::json) AS t(contact_id text, score_key text, threshold_id text, direction text, quiet boolean)
      JOIN contacts c ON c.id = t.contact_id`);
  }
  return changed;
}

/** Their crossings are quiet: nobody did anything. */
async function recomputeDirty(tx: Tx, model: ScoreModel, version: number, now: Date): Promise<number> {
  const rows = await tx.execute<{ contact_id: string }>(sql`DELETE FROM score_dirty WHERE contact_id IN (SELECT contact_id FROM score_dirty LIMIT ${SCORE_PAGE}) RETURNING contact_id`);
  const ids = [...rows].map((r) => r.contact_id);
  await recompute(tx, ids, model, version, now, () => true);
  return ids.length;
}

/** The pass and the fading wait for it. */
export async function rescoring(dbx: DbOrTx): Promise<boolean> {
  const [row] = await dbx.execute<{ busy: boolean }>(sql`SELECT progress IS NOT NULL AS busy FROM score_models WHERE state = 'live'`);
  return row?.busy === true;
}

export interface ScoringPassResult {
  full: boolean;
  awarded: number;
  people: string[];
}

/**
 * Nothing is given while a version scores the past, or before the first publish; the cursor still moves, so turning
 * scoring on never gives points live for old activity.
 */
export async function scoringPass(db: Db, now: Date = new Date()): Promise<ScoringPassResult> {
  return db.transaction(async (tx): Promise<ScoringPassResult> => {
    if (!(await scoringLock(tx)) || (await rescoring(tx))) return { full: false, awarded: 0, people: [] };
    const live = await liveModel(tx);
    if (live) await recomputeDirty(tx, live.model, live.version, now);
    await tx.execute(sql`INSERT INTO activity_cursors (name) VALUES ('scoring') ON CONFLICT (name) DO NOTHING`);
    const [cur] = await tx.execute<{ at: string | null; seq: string | null }>(sql`SELECT ${EXACT(sql`at`)} AS at, seq FROM activity_cursors WHERE name = 'scoring' FOR UPDATE`);
    // The overlap reads again what may have committed late, but never before the last scoring of the past began: that
    // scoring read it.
    const [settled] = await tx.execute<{ at: string | null }>(sql`SELECT ${EXACT(sql`at`)} AS at FROM activity_cursors WHERE name = 'scoring_settled'`);
    const overlapped = (cur?.at ? new Date(cur.at).getTime() : now.getTime()) - OVERLAP_MS;
    const since = new Date(Math.max(overlapped, settled?.at ? new Date(settled.at).getTime() : overlapped)).toISOString();
    const after = cur?.seq && cur.at ? sql`(a.seen_at, a.id) > (${cur.at}::timestamptz, ${cur.seq}::bigint)` : sql`a.seen_at >= ${since}::timestamptz`;
    const page = await tx.execute<{ at: string; id: string }>(sql`
      SELECT ${EXACT(sql`a.seen_at`)} AS at, a.id::text AS id FROM contact_activity a WHERE ${after} ORDER BY a.seen_at, a.id LIMIT ${SCORE_PAGE}`);
    const rows = [...page];
    const last = rows.at(-1);
    let got = new Map<string, boolean>();
    if (live && live.model.rules.length && last) {
      // Only activity from this version's floor on, and a browser's visits brought in by a join after it, however old:
      // back-filled visits count towards points as any.
      got = await awardRules(
        tx,
        live.model,
        live.version,
        sql`${after} AND (a.seen_at, a.id) <= (${last.at}::timestamptz, ${last.id}::bigint) AND (a.at >= ${live.floor.toISOString()}::timestamptz OR (NOT a.live AND a.kind IN ('page_view', 'site_event')))`,
      );
      await recompute(tx, [...got.keys()], live.model, live.version, now, (id) => !got.get(id));
    }
    const full = rows.length === SCORE_PAGE;
    if (full) await tx.execute(sql`UPDATE activity_cursors SET at = ${last!.at}::timestamptz, seq = ${last!.id} WHERE name = 'scoring'`);
    else await tx.execute(sql`UPDATE activity_cursors SET at = greatest(at, ${last?.at ?? null}::timestamptz, ${new Date(now.getTime() - OVERLAP_MS).toISOString()}::timestamptz), seq = NULL WHERE name = 'scoring'`);
    return { full, awarded: got.size, people: [...got.keys()] };
  });
}

/**
 * As a scoring of the past ends, the back-filled visits and site events the pass had not yet read are given their
 * points, quietly. One that already has points of any rule is passed over, so none is given twice.
 * Only after rules the pass was scoring under: a first publish, or one after scoring was off, scores the days it
 * chose and no older visit.
 */
export async function awardUnreadBackfill(tx: Tx, model: ScoreModel, version: number, started: string, now: Date): Promise<void> {
  if (!model.rules.length) return;
  const [before] = await tx.execute<{ rules: boolean }>(sql`
    SELECT jsonb_array_length(model->'rules') > 0 AS rules FROM score_models WHERE state = 'old' AND version < ${version} ORDER BY version DESC LIMIT 1`);
  if (!before?.rules) return;
  const [cur] = await tx.execute<{ at: string | null }>(sql`SELECT ${EXACT(sql`at`)} AS at FROM activity_cursors WHERE name = 'scoring'`);
  // Never below where the last scoring of the past began, as the pass's own overlap.
  const [settled] = await tx.execute<{ at: string | null }>(sql`SELECT ${EXACT(sql`at`)} AS at FROM activity_cursors WHERE name = 'scoring_settled'`);
  const from = new Date(Math.max(Math.min(cur?.at ? new Date(cur.at).getTime() : Date.parse(started), Date.parse(started)) - OVERLAP_MS, settled?.at ? Date.parse(settled.at) : 0)).toISOString();
  const got = await awardRules(
    tx,
    model,
    version,
    sql`a.seen_at >= ${from}::timestamptz AND a.seen_at < ${started}::timestamptz AND NOT a.live AND a.kind IN ('page_view', 'site_event')
      AND NOT EXISTS (SELECT 1 FROM point_awards p WHERE p.activity_id = a.id)`,
  );
  await recompute(tx, [...got.keys()], model, version, now, () => true);
}

export async function scoredPeople(dbx: DbOrTx, after: string | null, limit: number): Promise<string[]> {
  // Down the contacts in id order, asking each by index: a union of every award's person, made distinct again for each
  // page, read millions of rows a page.
  const rows = await dbx.execute<{ contact_id: string }>(sql`
    SELECT c.id AS contact_id FROM contacts c
    WHERE ${after ? sql`c.id > ${after}` : sql`TRUE`}
      AND (EXISTS (SELECT 1 FROM contact_scores s WHERE s.contact_id = c.id) OR EXISTS (SELECT 1 FROM point_awards p WHERE p.contact_id = c.id))
    ORDER BY c.id LIMIT ${limit}`);
  return [...rows].map((r) => r.contact_id);
}
