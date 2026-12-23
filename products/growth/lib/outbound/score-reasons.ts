import { sql, type SQL } from "drizzle-orm";
import { shortDate } from "@codefox/shared/format";
import type { Db } from "@/lib/db/client";
import { liveModel } from "@/lib/scoring/live";
import { contactScore, topPoints } from "@/lib/scoring/people";
import { isProspect } from "./prospects";
import { addReason } from "./reasons";

/**
 * Only a crossing up, never a quiet one a rescore made. Nothing enrols them. The cursor over `(at, id)` moves past
 * every crossing read, whether it gave a reason or not, so crossings that are never reasons never hold back newer
 * ones.
 */

export const SCORE_REASON_WINDOW_MS = 86_400_000;
const PAGE = 200;
const EXACT = (column: SQL) => sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

export async function scoreReasons(db: Db, now: Date = new Date()): Promise<number> {
  const [cur] = (await db.execute(sql`SELECT ${EXACT(sql`at`)} AS at, seq FROM activity_cursors WHERE name = 'outreach_score_reasons'`)) as unknown as Array<{ at: string | null; seq: string | null }>;
  const after = cur?.at && cur.seq ? sql`(c.at, c.id) > (${cur.at}::timestamptz, ${cur.seq}::bigint)` : sql`c.at >= ${new Date(now.getTime() - SCORE_REASON_WINDOW_MS).toISOString()}::timestamptz`;
  const crossings = (await db.execute(sql`
    SELECT c.id::text AS id, c.contact_id, c.threshold_id, c.at, ${EXACT(sql`c.at`)} AS cursor_at FROM score_crossings c
    WHERE c.direction = 'up' AND NOT c.quiet AND c.score_key = 'main' AND ${after} AND c.at <= ${now.toISOString()}::timestamptz
    ORDER BY c.at, c.id LIMIT ${PAGE}`)) as unknown as Array<{ id: string; contact_id: string; threshold_id: string; at: string; cursor_at: string }>;
  const last = crossings.at(-1);
  if (!last) return 0;
  const live = await liveModel(db);
  const names = new Map((live?.model.thresholds ?? []).map((t) => [t.id, t.name]));
  let written = 0;
  for (const c of crossings) {
    if (!(await isProspect(db, c.contact_id))) continue;
    const score = await contactScore(db, c.contact_id);
    const rules = [...new Set((await topPoints(db, c.contact_id, now)).map((l) => l.rule ?? "added by hand"))].slice(0, 3);
    const head = `Reached ${names.get(c.threshold_id) ?? "a score threshold"} on ${shortDate(c.at, { timeZone: "UTC" })} (${Math.round(score.value)} points`;
    const words = rules.length ? `${head}: ${rules.join(", ")})` : `${head})`;
    const done = await addReason(db, null, { contactId: c.contact_id, kind: "score", words: words.length > 140 ? `${head})`.slice(0, 140) : words, sourceRef: `scx:${c.id}`, seenAt: new Date(c.at) }, { source: "scoring", now });
    if (!("error" in done)) written++;
  }
  await db.execute(sql`
    INSERT INTO activity_cursors (name, at, seq) VALUES ('outreach_score_reasons', ${last.cursor_at}::timestamptz, ${last.id})
    ON CONFLICT (name) DO UPDATE SET at = EXCLUDED.at, seq = EXCLUDED.seq`);
  return written;
}
