import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms, responses } from "@/lib/db/schema";

/** How many weeks a row's sparkline draws, newest last. */
export const SPARK_WEEKS = 9;

/** What the forms list reads beside `listForms`: each form's recent life, live responses only (not drafts, test rows or deleted). */
export interface FormActivity {
  /** Responses per week, oldest first; the last entry is the 7 days to now. */
  weeks: number[];
  lastResponseAt: Date | null;
  /** Live responses still flagged as suspected spam. */
  suspectedSpam: number;
  /** Unfinished responses: respondents' saved partial answers (test rows excluded). */
  drafts: number;
  /** Submitted test-mode responses, not deleted: what Responses shows while a form is in test mode. */
  testResponses: number;
}

const WEEK_SECONDS = 7 * 24 * 60 * 60;
const live = and(inArray(responses.status, ["submitted", "edited"]), eq(responses.testMode, false), isNull(responses.deletedAt));

export async function formActivity(): Promise<Map<string, FormActivity>> {
  // The week length is inlined, not a bound parameter: GROUP BY repeats this expression, and Postgres
  // takes two placeholders ($1, $2) as two different expressions.
  const ago = sql<number>`floor(extract(epoch from (now() - ${responses.submittedAt})) / ${sql.raw(String(WEEK_SECONDS))})::int`;
  const [weekly, totals] = await Promise.all([
    db
      .select({ formId: responses.formId, ago, count: sql<number>`count(*)::int` })
      .from(responses)
      .where(and(live, gt(responses.submittedAt, sql`now() - make_interval(weeks => ${SPARK_WEEKS})`)))
      .groupBy(responses.formId, ago),
    db
      .select({
        formId: responses.formId,
        lastResponseAt: sql`max(${responses.submittedAt}) filter (where ${responses.status} <> 'draft' and not ${responses.testMode})`.mapWith(responses.submittedAt),
        suspectedSpam: sql<number>`count(*) filter (where ${responses.suspectedSpam} and ${responses.status} <> 'draft' and ${responses.deletedAt} is null and not ${responses.testMode})::int`,
        drafts: sql<number>`count(*) filter (where ${responses.status} = 'draft' and not ${responses.testMode})::int`,
        testResponses: sql<number>`count(*) filter (where ${responses.status} <> 'draft' and ${responses.deletedAt} is null and ${responses.testMode})::int`,
      })
      .from(responses)
      .groupBy(responses.formId),
  ]);

  const activity = new Map<string, FormActivity>();
  const entry = (formId: string) => {
    let found = activity.get(formId);
    if (!found) activity.set(formId, found = { weeks: Array(SPARK_WEEKS).fill(0), lastResponseAt: null, suspectedSpam: 0, drafts: 0, testResponses: 0 });
    return found;
  };
  for (const row of weekly) {
    if (row.ago >= 0 && row.ago < SPARK_WEEKS) entry(row.formId).weeks[SPARK_WEEKS - 1 - row.ago] += row.count;
  }
  for (const row of totals) {
    Object.assign(entry(row.formId), {
      lastResponseAt: (row.lastResponseAt as Date | null) ?? null,
      suspectedSpam: row.suspectedSpam,
      drafts: row.drafts,
      testResponses: row.testResponses,
    });
  }
  return activity;
}

/** When each form was made, for the list's Created sort; `listForms` carries only the last edit. */
export async function formCreatedAt(): Promise<Map<string, Date>> {
  const rows = await db.select({ id: forms.id, createdAt: forms.createdAt }).from(forms);
  return new Map(rows.map((row) => [row.id, row.createdAt]));
}
