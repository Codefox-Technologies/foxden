import { and, asc, eq, gte, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { forms, formSignups, pageSignups, pageTestDays, pageTestVariants, type PageTestLetter } from "@/lib/db/schema";
import { weightsOf } from "./assignment";
import { per100, RESULT_DAYS, type ResultDays } from "./results";
import { testFinding, type TestFinding } from "./test-stats";
import { utcDay } from "./visits";
import { PAGE_TEST_WORDS } from "./words";

/** A window (`days`) narrows the figures and the days; the finding is always the whole run's. */

export interface VariantResult {
  letter: PageTestLetter;
  label: string;
  weight: number;
  views: number;
  /** On a form that asks for a confirming click, the confirmed ones only. */
  signups: number;
  confirmed: number;
  per100: number | null;
  /** This variant's part of every view the test counted, in whole percent; null with none yet. */
  servedShare: number | null;
  byDay: Array<{ day: string; views: number; signups: number }>;
}

export interface TestResults {
  /** The window's days, or null for the whole run. */
  days: ResultDays | null;
  variants: VariantResult[];
  finding: TestFinding;
  words: readonly string[];
}

const DAY = 86_400_000;

export async function pageTestResults(dbx: DbOrTx, test: { id: string; startedAt: Date | null; endedAt: Date | null }, days: ResultDays | null = null, now = new Date()): Promise<TestResults> {
  const end = test.endedAt ?? now;
  const endDay = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
  const startAt = test.startedAt ?? end;
  const runDays = Math.max(1, Math.min(90, Math.round((endDay - Date.UTC(startAt.getUTCFullYear(), startAt.getUTCMonth(), startAt.getUTCDate())) / DAY) + 1));
  const span = days ?? runDays;
  const from = new Date(endDay - (span - 1) * DAY);
  const variants = await dbx.select().from(pageTestVariants).where(eq(pageTestVariants.testId, test.id)).orderBy(asc(pageTestVariants.letter));
  const [dayRows, signupRows, whole] = await Promise.all([
    dbx
      .select({ variantId: pageTestDays.variantId, day: sql<string>`${pageTestDays.day}::text`, views: pageTestDays.views })
      .from(pageTestDays)
      .where(and(eq(pageTestDays.testId, test.id), gte(pageTestDays.day, utcDay(from)))),
    dbx
      .select({
        variantId: pageSignups.variantId,
        day: sql<string>`(${formSignups.createdAt} AT TIME ZONE 'UTC')::date::text`,
        // The sign-ups the finding counts (`testCounts`), so the table and the sentence agree.
        signups: sql<number>`count(*) FILTER (WHERE NOT ${forms.confirm} OR ${formSignups.state} = 'confirmed')::int`,
        confirmed: sql<number>`count(*) FILTER (WHERE ${formSignups.state} = 'confirmed')::int`,
      })
      .from(pageSignups)
      .innerJoin(formSignups, eq(formSignups.id, pageSignups.signupId))
      .innerJoin(forms, eq(forms.id, formSignups.formId))
      .innerJoin(pageTestVariants, eq(pageTestVariants.id, pageSignups.variantId))
      .where(and(eq(pageTestVariants.testId, test.id), gte(formSignups.createdAt, from)))
      .groupBy(pageSignups.variantId, sql`2`),
    testCounts(dbx, test.id),
  ]);
  const weights = weightsOf(variants);
  const dayList = Array.from({ length: span }, (_, i) => utcDay(new Date(from.getTime() + i * DAY)));
  const results = variants.map((v, i): VariantResult => {
    const viewsOn = new Map(dayRows.filter((r) => r.variantId === v.id).map((r) => [r.day, r.views]));
    const signs = signupRows.filter((r) => r.variantId === v.id);
    const signsOn = new Map(signs.map((r) => [r.day, r.signups]));
    const byDay = dayList.map((day) => ({ day, views: viewsOn.get(day) ?? 0, signups: signsOn.get(day) ?? 0 }));
    const views = byDay.reduce((n, d) => n + d.views, 0);
    const signups = signs.reduce((n, d) => n + d.signups, 0);
    return { letter: v.letter, label: v.label, weight: weights[i]!, views, signups, confirmed: signs.reduce((n, d) => n + d.confirmed, 0), per100: per100(signups, views), servedShare: null, byDay };
  });
  const total = results.reduce((n, r) => n + r.views, 0);
  for (const r of results) r.servedShare = total > 0 ? Math.round((r.views / total) * 100) : null;
  return { days, variants: results, finding: runningFinding(whole), words: [PAGE_TEST_WORDS.howSplit, PAGE_TEST_WORDS.uneven, PAGE_TEST_WORDS.exact] };
}

/**
 * Anyone can post a form, so on a form that asks for a confirming click only confirmed sign-ups count here; a form
 * without confirmation counts every one.
 */
export async function testCounts(dbx: DbOrTx, testId: string): Promise<Array<{ letter: PageTestLetter; views: number; signups: number; weight: number }>> {
  const rows = await dbx
    .select({
      letter: pageTestVariants.letter,
      weight: pageTestVariants.weight,
      // Named by table: inside the joins below a bare "id" would be any of them.
      views: sql<number>`coalesce((SELECT sum(d.views) FROM page_test_days d WHERE d.variant_id = page_test_variants.id), 0)::int`,
      signups: sql<number>`(SELECT count(*) FROM page_signups s JOIN form_signups f ON f.id = s.signup_id JOIN forms fo ON fo.id = f.form_id WHERE s.variant_id = page_test_variants.id AND (NOT fo.confirm OR f.state = 'confirmed'))::int`,
    })
    .from(pageTestVariants)
    .where(eq(pageTestVariants.testId, testId))
    .orderBy(asc(pageTestVariants.letter));
  const weights = weightsOf(rows);
  return rows.map((r, i) => ({ letter: r.letter, views: r.views, signups: r.signups, weight: weights[i]! }));
}

/**
 * One dropped to weight 0 is stopped, so it is never the leader, on the card or for the clear-leader job, however it
 * did before it stopped.
 */
export function runningFinding(counts: ReadonlyArray<{ letter: string; views: number; signups: number; weight: number }>): TestFinding {
  const running = counts.filter((c) => c.weight > 0);
  if (running.length === 1 && counts.length > 1) return { leader: null, gap: null, low: null, high: null, clear: false, sentence: PAGE_TEST_WORDS.oneRunning(running[0]!.letter) };
  return testFinding(running);
}

export { RESULT_DAYS };
