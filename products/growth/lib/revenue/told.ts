import { sql } from "drizzle-orm";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import type { SurveyChoice } from "@/lib/db/schema";
import { OTHER_ID } from "@/lib/feedback/logic";
import { channelCase, loadChannels, touchColumns } from "./channels";
import { mayReadRevenue, periodSpan, type RevenueScope, type Span } from "./revenue";

/**
 * Two lists side by side, never blended: "What we saw" is tracking, "What they told us" is people's own answer to
 * "How did you hear about us?" (the `heard` survey, or a field marked `measures: "heard"`), each person once, by
 * their newest answer. Neither list ever feeds credit.
 */

/** Under this many people, never a percentage. */
export const TOLD_WORDS_UNDER = 10;
export const TOLD_OTHER = "Other";

export interface ToldAnswer {
  contactId: string;
  at: Date;
  via: "survey" | "form";
  labels: string[];
  words: string;
}

export interface ToldRow {
  label: string;
  people: number;
  words: string[];
}

export interface ToldList {
  people: number;
  /** Largest first. A person who picked two options counts in both, so shares are of the people who answered. */
  rows: ToldRow[];
  answers: Array<{ said: string; at: Date }>;
}

export interface SawList {
  people: number;
  rows: Array<{ label: string; people: number }>;
}

export interface HowTheyHeard {
  period: Span;
  saw: SawList;
  told: ToldList;
}

export function toldLine(a: Pick<ToldAnswer, "labels" | "words">): string {
  const named = a.labels.filter((l) => l !== TOLD_OTHER);
  const own = a.words ? `${TOLD_OTHER}: ${a.words}` : a.labels.includes(TOLD_OTHER) ? TOLD_OTHER : "";
  return [...named, ...(own ? [own] : [])].join(", ");
}

export function countTold(answers: readonly ToldAnswer[]): ToldList {
  const rows = new Map<string, ToldRow>();
  const newest = [...answers].sort((a, b) => b.at.getTime() - a.at.getTime());
  for (const a of newest) {
    const labels = new Set(a.labels.length ? a.labels : [TOLD_OTHER]);
    if (a.words) labels.add(TOLD_OTHER);
    for (const label of labels) {
      const row = rows.get(label) ?? { label, people: 0, words: [] };
      row.people += 1;
      if (label === TOLD_OTHER && a.words) row.words.push(a.words);
      rows.set(label, row);
    }
  }
  return {
    people: answers.length,
    rows: [...rows.values()].sort((a, b) => b.people - a.people || a.label.localeCompare(b.label)),
    answers: answers.length < TOLD_WORDS_UNDER ? newest.map((a) => ({ said: toldLine(a), at: a.at })) : [],
  };
}

type RawAnswer = {
  contact_id: string;
  at: Date | string;
  via: "survey" | "form";
  choices: string[];
  words: string | null;
  options: SurveyChoice[];
  other_label: string;
};

const lower = (s: string) => s.trim().toLowerCase();

function readAnswer(r: RawAnswer, known: ReadonlyMap<string, string>): ToldAnswer {
  const at = r.at instanceof Date ? r.at : new Date(r.at);
  const words = (r.words ?? "").trim();
  if (r.via === "form") {
    const match = known.get(lower(words));
    return {
      contactId: r.contact_id,
      at,
      via: "form",
      labels: match ? [match] : [TOLD_OTHER],
      words: match ? "" : words,
    };
  }
  const byId = new Map(r.options.map((o) => [o.id, o.label]));
  const labels = r.choices.map((id) => (id === OTHER_ID ? TOLD_OTHER : byId.get(id))).filter((l): l is string => Boolean(l));
  return {
    contactId: r.contact_id,
    at,
    via: "survey",
    labels: [...new Set(labels)],
    words,
  };
}

async function knownLabels(dbx: DbOrTx): Promise<Map<string, string>> {
  const rows = await dbx.execute<{ choices: SurveyChoice[] }>(sql`SELECT choices FROM surveys WHERE starter = 'heard' ORDER BY created_at, id`);
  const out = new Map<string, string>();
  for (const r of rows) for (const c of r.choices ?? []) if (!out.has(lower(c.label))) out.set(lower(c.label), c.label);
  return out;
}

/**
 * With a span, each person's newest answer in it; with a contact, that person's newest answer ever. Survey answers
 * that name nobody are no one's to count.
 */
async function toldAnswers(dbx: DbOrTx, where: { from: Date; to: Date } | { contactId: string }): Promise<ToldAnswer[]> {
  const span = "from" in where ? where : null;
  const contactId = "contactId" in where ? where.contactId : null;
  const survey = span ? sql`a.answered_at >= ${span.from.toISOString()}::timestamptz AND a.answered_at < ${span.to.toISOString()}::timestamptz` : sql`a.contact_id = ${contactId}`;
  const form = span ? sql`fs.created_at >= ${span.from.toISOString()}::timestamptz AND fs.created_at < ${span.to.toISOString()}::timestamptz` : sql`fs.contact_id = ${contactId}`;
  const rows = await dbx.execute<RawAnswer>(sql`
    SELECT DISTINCT ON (x.contact_id) x.contact_id, x.at, x.via, x.choices, x.words, x.options, x.other_label
    FROM (
      SELECT a.contact_id, a.answered_at AS at, 'survey' AS via, a.choices, a.other_words AS words, s.choices AS options, s.other_label
      FROM survey_web_answers a JOIN surveys s ON s.id = a.survey_id
      WHERE s.starter = 'heard' AND a.contact_id IS NOT NULL AND a.set_aside_at IS NULL AND (cardinality(a.choices) > 0 OR a.other_words <> '') AND ${survey}
      UNION ALL
      SELECT fs.contact_id, fs.created_at, 'form', '{}'::text[], fs.answers ->> ('attr:' || (fld ->> 'key')), '[]'::jsonb, ''
      FROM form_signups fs JOIN forms f ON f.id = fs.form_id CROSS JOIN LATERAL jsonb_array_elements(f.fields) fld
      WHERE fld ->> 'measures' = 'heard' AND coalesce(fs.answers ->> ('attr:' || (fld ->> 'key')), '') <> '' AND ${form}
    ) x
    ORDER BY x.contact_id, x.at DESC, x.via DESC`);
  if (!rows.length) return [];
  const known = await knownLabels(dbx);
  return [...rows].map((r) => readAnswer(r, known));
}

async function sawList(dbx: DbOrTx, span: { from: Date; to: Date }): Promise<SawList> {
  const set = await loadChannels(dbx);
  const rows = await dbx.execute<{ channel: string; n: number }>(sql`
    WITH joined AS (
      SELECT DISTINCT contact_id FROM touches WHERE kind IN ('signup', 'referral') AND at >= ${span.from.toISOString()}::timestamptz AND at < ${span.to.toISOString()}::timestamptz
    ), first AS (
      SELECT DISTINCT ON (t.contact_id) t.* FROM touches t JOIN joined j ON j.contact_id = t.contact_id ORDER BY t.contact_id, t.at, t.id
    )
    SELECT ${channelCase(set, touchColumns("first"))} AS channel, count(*)::int AS n FROM first GROUP BY 1`);
  const names = new Map(set.channels.map((c) => [c.id, c.name]));
  const out = rows.map((r) => ({ label: names.get(r.channel) ?? r.channel, people: r.n })).sort((a, b) => b.people - a.people || a.label.localeCompare(b.label));
  return { people: out.reduce((a, r) => a + r.people, 0), rows: out };
}

/** Both lists for Results' period, or null for a person who may not read revenue. */
export async function howTheyHeard(dbx: DbOrTx, user: User, scope: RevenueScope): Promise<HowTheyHeard | null> {
  if (!(await mayReadRevenue(dbx, user))) return null;
  const period = await periodSpan(dbx, scope);
  const [saw, answers] = await Promise.all([sawList(dbx, period), toldAnswers(dbx, period)]);
  return { period, saw, told: countTold(answers) };
}

/** A person's own newest answer, for "How they found you" on their page; null when they never answered. */
export async function personTold(dbx: DbOrTx, contactId: string): Promise<ToldAnswer | null> {
  return (await toldAnswers(dbx, { contactId }))[0] ?? null;
}
