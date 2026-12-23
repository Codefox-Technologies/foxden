import { sql } from "drizzle-orm";
import { HEAD } from "@/lib/brand/head";
import { companyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { carriesPeople, type PostMessage } from "@/lib/destinations/messages";
import { queuePost } from "@/lib/destinations/posts";
import { enqueueJob } from "@/lib/jobs/service";

/**
 * A destination gets at most one low-score post a minute, naming at most ten. Who answered and their words are
 * carried unless the survey leaves people out.
 */

const MINUTE_MS = 60_000;
export const SCORE_POST_LINES = 10;

const minuteOf = (at: Date): number => Math.floor(at.getTime() / MINUTE_MS) * MINUTE_MS;

export async function queueScorePosts(tx: DbOrTx, survey: { lowScoreDestinationIds: readonly string[] }, now: Date): Promise<void> {
  const minute = minuteOf(now);
  for (const destinationId of new Set(survey.lowScoreDestinationIds)) {
    await enqueueJob(tx, "feedback.score_posts", { destinationId, from: new Date(minute).toISOString() }, { idempotencyKey: `feedback.score_posts:${destinationId}:${minute}`, runAt: new Date(minute + MINUTE_MS) });
  }
}

const WHERE_WORDS: Record<string, string> = { email: "in an email", site: "on the website", link: "by its link" };
/** The webhook's JSON carries it whole. */
const WORDS_IN_LINE = 160;

export interface PostedPerson {
  contactId: string;
  email: string;
  first: string | null;
  last: string | null;
}

export function personWords(p: PostedPerson): string {
  const name = [p.first, p.last].filter((v) => v && v.trim()).join(" ").trim();
  return name ? `${name} (${p.email})` : p.email;
}

/**
 * In an erasure: a post not sent yet that names this person among several is dropped with its body cleared, so a
 * destination fixed later never gets them. A post naming them alone goes with them (`destination_posts.contact_id`).
 */
export async function dropPostsNaming(tx: DbOrTx, contact: { id: string; normalizedEmail: string }, now: Date = new Date()): Promise<number> {
  const rows = (await tx.execute(sql`
    UPDATE destination_posts SET state = 'dropped', body = NULL, reason = 'Not sent: a person it named was erased.', finished_at = ${now.toISOString()}::timestamptz, lease_until = NULL
    WHERE source IN ('survey', 'signup') AND state IN ('queued', 'sending', 'failed') AND body IS NOT NULL
      AND (strpos(body, ${contact.id}) > 0 OR strpos(lower(body), ${contact.normalizedEmail}) > 0)
    RETURNING id`)) as unknown as Array<{ id: string }>;
  return rows.length;
}

const quoted = (words: string): string => {
  const one = words.replace(/\s+/g, " ").trim();
  return one.length > WORDS_IN_LINE ? `${one.slice(0, WORDS_IN_LINE - 1).trimEnd()}…` : one;
};

type ScoreRow = { name: string; score: number; max: number; via: string; who?: (PostedPerson & { words: string }) | null };

export function scoreLines(rows: ReadonlyArray<ScoreRow>): string[] {
  const lines = rows.slice(0, SCORE_POST_LINES).map((r) => {
    const said = `A low score (${r.score} of ${r.max}) on ${r.name}, ${WHERE_WORDS[r.via] ?? "on the website"}`;
    if (!r.who) return `${said}.`;
    const words = quoted(r.who.words);
    return `${said}, from ${personWords(r.who)}${words ? `: "${words}"` : "."}`;
  });
  const more = rows.length - SCORE_POST_LINES;
  if (more > 0) lines.push(`${more} more low ${more === 1 ? "score" : "scores"} this minute.`);
  return lines;
}

/** An answer nobody is joined to, or given with "Leave my name off", never carries anyone. */
export async function runScorePosts(db: Db, payload: Record<string, unknown>): Promise<void> {
  const destinationId = String(payload.destinationId ?? "");
  const from = new Date(String(payload.from ?? ""));
  if (!destinationId || Number.isNaN(from.getTime())) return;
  const to = new Date(from.getTime() + MINUTE_MS);
  const rows = (await db.execute(sql`
    SELECT s.id, s.name, s.scale_max AS max, s.leave_out_people AS "leaveOut", a.score, a.via, a.at, a.comment,
      c.id AS "contactId", c.email, c.first_name AS first, c.last_name AS last FROM (
      SELECT survey_id, score, 'email' AS via, answered_at AS at, contact_id, comment FROM survey_answers
      WHERE band = 'low' AND set_aside_at IS NULL AND answered_at >= ${from.toISOString()}::timestamptz AND answered_at < ${to.toISOString()}::timestamptz
      UNION ALL
      SELECT survey_id, score, via, answered_at AS at, contact_id, comment FROM survey_web_answers
      WHERE band = 'low' AND set_aside_at IS NULL AND score IS NOT NULL AND answered_at >= ${from.toISOString()}::timestamptz AND answered_at < ${to.toISOString()}::timestamptz
    ) a JOIN surveys s ON s.id = a.survey_id LEFT JOIN contacts c ON c.id = a.contact_id
    WHERE ${destinationId} = ANY(s.low_score_destination_ids)
    ORDER BY a.at, s.id`)) as unknown as Array<{ id: string; name: string; max: number; leaveOut: boolean; score: number; via: string; comment: string; contactId: string | null; email: string | null; first: string | null; last: string | null }>;
  if (rows.length === 0) return;
  const read: Array<ScoreRow & { id: string }> = rows.map((r) => ({
    ...r,
    who: r.contactId && r.email && carriesPeople({ keepHours: null, leaveOut: r.leaveOut }) ? { contactId: r.contactId, email: r.email, first: r.first, last: r.last, words: r.comment ?? "" } : null,
  }));
  const base = env().BASE_URL.replace(/\/+$/, "");
  const people = new Set(read.flatMap((r) => (r.who ? [r.who.contactId] : [])));
  const message: PostMessage = {
    lines: scoreLines(read),
    link: { label: `See it in ${HEAD.name}`, url: people.size === 1 ? `${base}/contacts/${[...people][0]}` : `${base}/contacts` },
    footer: `Survey low scores for ${await companyName(db)}`,
    data: {
      kind: "low_scores",
      at: from.toISOString(),
      scores: read.map((r) => ({ survey_id: r.id, name: r.name, score: r.score, out_of: r.max, where: r.via, ...(r.who ? { person: { contact_id: r.who.contactId, email: r.who.email, first_name: r.who.first, last_name: r.who.last }, words: r.who.words } : {}) })),
    },
  };
  // A post naming one person is theirs: erasing them deletes it while it waits.
  await queuePost(db, { destinationId, source: "survey", eventType: "growth.surveys.low_scores", summary: `${rows.length} low ${rows.length === 1 ? "score" : "scores"}`, message, contactId: people.size === 1 ? [...people][0]! : null });
}
