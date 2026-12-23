import { createHash } from "node:crypto";
import { type GrowthScoreEvent } from "@codefox/shared/contracts/growth-fennec.ts";
import { sql } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { getDb, type Db } from "@/lib/db/client";
import { tellFennec, askFennec } from "@/lib/fennec/client";
import { contactsChanged } from "@codefox/shared/suite/fennec-growth-messages.ts";
import { linked } from "@/lib/fennec/state";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { liveModel } from "./live";

/**
 * Clears go first: a person who objected or was erased (by Fennec's id alone), and, while the rules say not to send
 * the score, everyone it was sent before. Only to a Fennec whose contacts answer lists `score`; a refused batch stays
 * waiting.
 */

export const FENNEC_EVERY_MS = 60_000;
const BATCH = 200;
const MOVE = 5;
const HOUR = 3_600_000;
const REFUSED_TELL_MS = 24 * HOUR;

let takes: { at: number; yes: boolean } | null = null;
export const forgetFennecScoreKind = (): void => {
  takes = null;
};
/** Null while it cannot be asked. Kept ten minutes. */
export async function fennecTakesScore(): Promise<boolean | null> {
  if (!linked()) return false;
  if (takes && Date.now() - takes.at < 10 * 60_000) return takes.yes;
  const asked = await askFennec(contactsChanged, { ids: ["timeline-kinds-check"] });
  if (!asked.ok) return null;
  takes = { at: Date.now(), yes: (asked.data.timelineKinds ?? []).includes("score") };
  return takes.yes;
}

const batchIdOf = (keys: readonly string[]): string => `scr_${createHash("sha256").update([...keys].sort().join("\n")).digest("hex").slice(0, 40)}`;

export interface ScoresSent {
  state: "done" | "off" | "older_fennec" | "trouble";
  sent: number;
  cleared: number;
}

async function send(events: GrowthScoreEvent[]): Promise<boolean> {
  const asked = await tellFennec({ batchId: batchIdOf(events.map((e) => `${e.contactId}|${e.at}|${e.score}`)), events });
  return asked.ok;
}

/**
 * A Fennec that has refused them (or could not be reached) for a day is said to the managers once; the next run that
 * goes through forgets it.
 */
export async function sendScoresToFennec(db: Db, now: Date = new Date()): Promise<ScoresSent> {
  const out = await sendOwed(db, now);
  if (out.state === "trouble") {
    const [row] = await db.execute<{ since: string | Date }>(sql`
      UPDATE fennec_link SET scores_refused_since = coalesce(scores_refused_since, ${now.toISOString()}::timestamptz) WHERE id = 1 RETURNING scores_refused_since AS since`);
    if (row && now.getTime() - new Date(row.since).getTime() >= REFUSED_TELL_MS) {
      await tellManagers(db, {
        topic: "trouble",
        tone: "warning",
        title: "Fennec has refused the marketing scores for a day",
        body: "Fennec shows each person's score as it was when it last took one. They are sent again by themselves once Fennec takes them.",
        href: "/settings/connections#fennec",
        groupKey: `scoring:fennec_refused:${new Date(row.since).toISOString()}`,
      });
    }
  } else if (out.state === "done") {
    await db.execute(sql`UPDATE fennec_link SET scores_refused_since = NULL WHERE id = 1 AND scores_refused_since IS NOT NULL`);
  }
  return out;
}

async function sendOwed(db: Db, now: Date): Promise<ScoresSent> {
  const out: ScoresSent = { state: "done", sent: 0, cleared: 0 };
  if (!linked()) return { ...out, state: "off" };
  const live = await liveModel(db);
  // Scoring turned off sends nothing, whatever its switch kept.
  const toFennec = live ? live.model.to_fennec !== false && !live.clear : false;
  const [owed] = await db.execute<{ clears: boolean; sent: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM fennec_score_clears) AS clears, EXISTS (SELECT 1 FROM contact_scores WHERE score_key = 'main' AND fennec_sent_at IS NOT NULL) AS sent`);
  if (!owed?.clears && !live && !owed?.sent) return out;
  const kind = await fennecTakesScore();
  if (kind === false) return { ...out, state: "older_fennec" };
  if (kind === null) return { ...out, state: "trouble" };
  const at = now.toISOString();
  const clear = (contactId: string): GrowthScoreEvent => ({ kind: "score", contactId, at, score: null, band: null, url: null });

  // The clears owed: an objection, an erase.
  for (;;) {
    const rows = [...(await db.execute<{ id: string }>(sql`SELECT fennec_contact_id AS id FROM fennec_score_clears ORDER BY queued_at, fennec_contact_id LIMIT ${BATCH}`))];
    if (!rows.length) break;
    if (!(await send(rows.map((r) => clear(r.id))))) return { ...out, state: "trouble" };
    await db.execute(sql`DELETE FROM fennec_score_clears WHERE fennec_contact_id IN ${rows.map((r) => r.id)} AND queued_at <= ${at}::timestamptz`);
    out.cleared += rows.length;
    if (rows.length < BATCH) break;
  }

  // Not sent to Fennec any more: everyone sent before is cleared once.
  if (!toFennec) {
    for (;;) {
      const rows = [
        ...(await db.execute<{ contact_id: string; fennec: string }>(sql`
          SELECT s.contact_id, c.fennec_contact_id AS fennec FROM contact_scores s JOIN contacts c ON c.id = s.contact_id AND c.fennec_contact_id IS NOT NULL
          WHERE s.score_key = 'main' AND s.fennec_sent_at IS NOT NULL ORDER BY s.contact_id LIMIT ${BATCH}`)),
      ];
      if (!rows.length) break;
      if (!(await send(rows.map((r) => clear(r.fennec))))) return { ...out, state: "trouble" };
      await db.execute(sql`UPDATE contact_scores SET fennec_sent = NULL, fennec_band = NULL, fennec_sent_at = NULL WHERE score_key = 'main' AND contact_id IN ${rows.map((r) => r.contact_id)}`);
      out.cleared += rows.length;
      if (rows.length < BATCH) break;
    }
    return out;
  }

  // The scores that moved enough: a threshold changed, or 5 points or more, at most once an hour each.
  const names = new Map(live!.model.thresholds.map((t) => [t.id, t.name]));
  const base = env().BASE_URL.replace(/\/+$/, "");
  for (;;) {
    const rows = [
      ...(await db.execute<{ contact_id: string; fennec: string; score: number; band: string | null }>(sql`
        SELECT s.contact_id, c.fennec_contact_id AS fennec, round(s.value)::int AS score, s.band
        FROM contact_scores s JOIN contacts c ON c.id = s.contact_id AND c.fennec_contact_id IS NOT NULL
        WHERE s.score_key = 'main'
          AND (s.fennec_sent_at IS NULL OR s.fennec_sent_at <= ${new Date(now.getTime() - HOUR).toISOString()}::timestamptz)
          AND (CASE WHEN s.fennec_sent_at IS NULL THEN round(s.value) <> 0 OR s.band IS NOT NULL
                    ELSE s.band IS DISTINCT FROM s.fennec_band OR abs(round(s.value) - coalesce(s.fennec_sent, 0)) >= ${MOVE} END)
        ORDER BY s.contact_id LIMIT ${BATCH}`)),
    ];
    if (!rows.length) break;
    const events = rows.map((r): GrowthScoreEvent => ({ kind: "score", contactId: r.fennec, at, score: r.score, band: r.band ? (names.get(r.band) ?? null) : null, url: `${base}/contacts/${encodeURIComponent(r.contact_id)}?show=points` }));
    if (!(await send(events))) return { ...out, state: "trouble" };
    await db.execute(sql`
      UPDATE contact_scores s SET fennec_sent = x.score, fennec_band = x.band, fennec_sent_at = ${at}::timestamptz
      FROM json_to_recordset(${JSON.stringify(rows.map((r) => ({ id: r.contact_id, score: r.score, band: r.band })))}::json) AS x(id text, score int, band text)
      WHERE s.contact_id = x.id AND s.score_key = 'main'`);
    out.sent += rows.length;
    if (rows.length < BATCH) break;
  }
  return out;
}

export async function runFennecScores(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  try {
    await sendScoresToFennec(db, now);
  } finally {
    await enqueueNextRun(db, "scoring.fennec", jobId, new Date(now.getTime() + FENNEC_EVERY_MS));
  }
}

export async function enqueueFennecScoresOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "scoring.fennec", `scoring.fennec:boot:${new Date().toISOString().slice(0, 16)}`);
}
