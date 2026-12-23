import { and, asc, desc, eq, gt, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { clampLimit } from "@codefox/shared/list/params.ts";
import type { DbOrTx } from "@/lib/db/client";
import { journeys, journeyVersions, type JourneyState } from "@/lib/db/schema";
import { decodeCursor, encodeCursor } from "@/lib/cursor";
import type { JourneyDefinition } from "./definition";
import type { JourneyRow } from "./journeys";
import { enteredSince, goalCounts } from "./figures";

export interface JourneyListRow {
  journey: JourneyRow;
  definition: JourneyDefinition | null;
  waiting: { versionId: string; kind: "start" | "publish"; askedBy: string | null; askedByName: string | null; askedAt: Date | null; note: string | null } | null;
  topicName: string | null;
  figures: ListFigures;
}

export interface ListFigures {
  inNow: number;
  held: number;
  entered30d: number;
  sent30d: number;
  /** Of the messages sent in the last 30 days, how many a person clicked in (likely mail scanners left out). */
  clicked30d: number;
  goal: { reached: number; of: number } | null;
}

const DAY = 86_400_000;

export async function listFigures(dbx: DbOrTx, rows: ReadonlyArray<{ id: string; definition: JourneyDefinition | null }>, now: Date): Promise<Map<string, ListFigures>> {
  const out = new Map<string, ListFigures>();
  const ids = rows.map((r) => r.id);
  if (!ids.length) return out;
  const since = new Date(now.getTime() - 30 * DAY).toISOString();
  const people = (await dbx.execute(sql`
    SELECT journey_id,
      count(*) FILTER (WHERE state = 'active')::int AS in_now,
      count(*) FILTER (WHERE state = 'held')::int AS held,
      count(*) FILTER (WHERE ${enteredSince(since)})::int AS entered
    FROM journey_enrolments WHERE journey_id IN ${ids} GROUP BY journey_id`)) as unknown as Array<{ journey_id: string; in_now: number; held: number; entered: number }>;
  const mail = (await dbx.execute(sql`
    SELECT c.journey_id,
      count(*) FILTER (WHERE r.state IN ('sent', 'delivered', 'bounced', 'complained'))::int AS sent,
      count(*) FILTER (WHERE r.state IN ('sent', 'delivered', 'bounced', 'complained') AND r.clicks > r.auto_clicks)::int AS clicked
    FROM campaigns c JOIN campaign_recipients r ON r.campaign_id = c.id
    WHERE c.journey_id IN ${ids} AND r.sent_at >= ${since}
    GROUP BY c.journey_id`)) as unknown as Array<{ journey_id: string; sent: number; clicked: number }>;
  const byPeople = new Map(people.map((p) => [p.journey_id, p]));
  const byMail = new Map(mail.map((m) => [m.journey_id, m]));
  for (const r of rows) {
    const p = byPeople.get(r.id);
    const m = byMail.get(r.id);
    out.set(r.id, { inNow: p?.in_now ?? 0, held: p?.held ?? 0, entered30d: p?.entered ?? 0, sent30d: m?.sent ?? 0, clicked30d: m?.clicked ?? 0, goal: null });
  }
  for (const r of rows) {
    const goal = r.definition?.goal;
    if (!goal) continue;
    const counts = goalCounts(goal.within_days, now);
    const [g] = (await dbx.execute(sql`SELECT ${counts.reached} AS reached, ${counts.of} AS of FROM journey_enrolments WHERE journey_id = ${r.id}`)) as unknown as Array<{ reached: number; of: number }>;
    out.get(r.id)!.goal = { reached: g?.reached ?? 0, of: g?.of ?? 0 };
  }
  return out;
}

export async function listJourneys(
  dbx: DbOrTx,
  input: { state?: JourneyState | null; waiting?: boolean; cursor?: string | null; before?: string | null; limit?: number } = {},
  now: Date = new Date(),
): Promise<{ rows: JourneyListRow[]; next: string | null; prev: string | null }> {
  const limit = clampLimit(input.limit, { fallback: 50, max: 200 });
  const where: SQL[] = [];
  if (input.state) where.push(eq(journeys.state, input.state));
  if (input.waiting) {
    where.push(
      sql`(EXISTS (SELECT 1 FROM journey_versions w WHERE w.journey_id = ${journeys.id} AND w.state = 'waiting')
        OR EXISTS (SELECT 1 FROM journey_enrolments h WHERE h.journey_id = ${journeys.id} AND h.state = 'held'))`,
    );
  }
  const back = input.before ? decodeCursor(input.before) : null;
  const at = !back && input.cursor ? decodeCursor(input.cursor) : null;
  if (at) where.push(or(lt(journeys.updatedAt, at.at), and(eq(journeys.updatedAt, at.at), lt(journeys.id, at.id)))!);
  if (back) where.push(or(gt(journeys.updatedAt, back.at), and(eq(journeys.updatedAt, back.at), gt(journeys.id, back.id)))!);
  const found = await dbx
    .select({ j: journeys, topicName: sql<string | null>`(SELECT t.name FROM topics t WHERE t.id = coalesce(${journeys.topicId}, (SELECT v.topic_id FROM journey_versions v WHERE v.id = ${journeys.draftVersionId})))` })
    .from(journeys)
    .where(where.length ? and(...where) : undefined)
    .orderBy(...(back ? [asc(journeys.updatedAt), asc(journeys.id)] : [desc(journeys.updatedAt), desc(journeys.id)]))
    .limit(limit + 1);
  const more = found.length > limit;
  const read = found.slice(0, limit);
  const page = back ? read.reverse() : read;
  const versionIds = page.flatMap((r) => [r.j.liveVersionId, r.j.draftVersionId]).filter((v): v is string => Boolean(v));
  const versions = versionIds.length
    ? await dbx
        .select({ v: journeyVersions, askedByName: sql<string | null>`(SELECT u.name FROM users u WHERE u.id = ${journeyVersions.askedBy})` })
        .from(journeyVersions)
        .where(inArray(journeyVersions.id, versionIds))
    : [];
  const byId = new Map(versions.map((v) => [v.v.id, v]));
  const defs = page.map((r) => ({ id: r.j.id, definition: (byId.get(r.j.liveVersionId ?? "") ?? byId.get(r.j.draftVersionId ?? ""))?.v.definition ?? null }));
  const figures = await listFigures(dbx, defs, now);
  const rows = page.map((r, i): JourneyListRow => {
    const draft = r.j.draftVersionId ? byId.get(r.j.draftVersionId) : undefined;
    return {
      journey: r.j,
      definition: defs[i]!.definition,
      waiting:
        draft && draft.v.state === "waiting"
          ? { versionId: draft.v.id, kind: draft.v.askKind ?? "start", askedBy: draft.v.askedBy, askedByName: draft.askedByName, askedAt: draft.v.askedAt, note: draft.v.askNote }
          : null,
      topicName: r.topicName,
      figures: figures.get(r.j.id)!,
    };
  });
  const cursorOf = (row: JourneyListRow | undefined) => (row ? encodeCursor(row.journey.updatedAt, row.journey.id) : null);
  return { rows, next: back || more ? cursorOf(rows.at(-1)) : null, prev: back ? (more ? cursorOf(rows[0]) : null) : at ? cursorOf(rows[0]) : null };
}
