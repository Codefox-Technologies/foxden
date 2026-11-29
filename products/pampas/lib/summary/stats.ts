import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { forms, formVersions, instanceSettings, responses } from "@/lib/db/schema";
import { MIN_TIMED_MS } from "@/lib/exports/csv";
import { responseFilterWhere, type ResponseFilter } from "@/lib/responses/filter";

// MIN_TIMED_MS: a sub-second fill is untimed, so it never drags the median to "0s".
const timedDuration = sql`((${responses.meta}->>'durationMs')::bigint)`;
const isTimed = sql`${timedDuration} >= ${MIN_TIMED_MS}`;

export interface SummaryStats {
  submitted: number;
  drafts: number;
  completionRate: number | null;
  medianDurationMs: number | null;
  dropOff: Array<{ pageId: string; title: string | null; drafts: number }>;
  /** Stated in the UI: drafts purge, so drop-off is a window, not all of time. */
  draftRetentionDays: number;
}

/**
 * Compute live response statistics and published-page drop-off for a form.
 * Duration comes from `meta.durationMs`; respondent edits leave `meta`
 * immutable, so the median always describes the original fill duration.
 */
export async function summaryStats(
  formId: string,
  filter: ResponseFilter,
  opts: { testMode?: boolean } = {},
): Promise<SummaryStats> {
  const countsCompletion = filter.filter === "all";
  const [submittedRows, draftRows, publishedRows, settingsRows] = await Promise.all([
    db
      .select({
        submitted: sql<number>`count(*)::int`,
        medianDurationMs: sql<number | null>`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${timedDuration}) FILTER (WHERE ${isTimed})`,
      })
      .from(responses)
      .where(responseFilterWhere(formId, filter, opts)),
    // Drafts are never spam or deleted, so under those filters there is no completion to speak of.
    countsCompletion
      ? db
        .select({
          currentPage: responses.currentPage,
          drafts: sql<number>`count(*)::int`,
        })
        .from(responses)
        .where(and(
          eq(responses.formId, formId),
          eq(responses.status, "draft"),
          isNull(responses.deletedAt),
          ...(filter.verified === "yes" ? [isNotNull(responses.verifiedEmail)] : []),
          ...(filter.verified === "no" ? [isNull(responses.verifiedEmail)] : []),
          ...(filter.recipientId === undefined ? [] : [eq(responses.recipientId, filter.recipientId)]),
          ...(opts.testMode === undefined ? [] : [eq(responses.testMode, opts.testMode)]),
        ))
        .groupBy(responses.currentPage)
      : Promise.resolve([] as Array<{ currentPage: string | null; drafts: number }>),
    db
      .select({ definition: formVersions.definition })
      .from(forms)
      .innerJoin(formVersions, eq(formVersions.id, forms.publishedVersionId))
      .where(eq(forms.id, formId))
      .limit(1),
    db
      .select({ draftRetentionDays: instanceSettings.draftRetentionDays })
      .from(instanceSettings)
      .where(eq(instanceSettings.id, "default"))
      .limit(1),
  ]);

  const submitted = submittedRows[0]?.submitted ?? 0;
  const drafts = draftRows.reduce((total, row) => total + row.drafts, 0);
  const total = submitted + drafts;
  const draftsByPage = new Map(draftRows.map((row) => [row.currentPage, row.drafts]));
  const pages = publishedRows[0]?.definition.pages ?? [];

  return {
    submitted,
    drafts,
    completionRate: !countsCompletion || total === 0 ? null : submitted / total,
    medianDurationMs: submittedRows[0]?.medianDurationMs ?? null,
    dropOff: pages.map((page) => ({
      pageId: page.id,
      title: page.title ?? null,
      drafts: draftsByPage.get(page.id) ?? 0,
    })),
    draftRetentionDays: settingsRows[0]?.draftRetentionDays ?? 30,
  };
}

/** What the Summary page's head says beside `summaryStats`: kept apart so the API's stats shape does not move. */
export interface SummaryFacts {
  firstSubmittedAt: Date | null;
  lastWeek: number;
  /** Fill durations in ms: the fastest, the middle half and the slowest; null below four timed responses. */
  durationSpread: { min: number; p25: number; p75: number; max: number } | null;
}

export async function summaryFacts(
  formId: string,
  filter: ResponseFilter,
  opts: { testMode?: boolean } = {},
): Promise<SummaryFacts> {
  const duration = timedDuration;
  const timed = isTimed;
  const [row] = await db
    .select({
      firstSubmittedAt: sql`min(${responses.submittedAt})`.mapWith(responses.submittedAt),
      lastWeek: sql<number>`count(*) filter (where ${responses.submittedAt} > now() - interval '7 days')::int`,
      timed: sql<number>`count(*) filter (where ${timed})::int`,
      min: sql<number | null>`min(${duration}) filter (where ${timed})`,
      p25: sql<number | null>`percentile_cont(0.25) within group (order by ${duration}) filter (where ${timed})`,
      p75: sql<number | null>`percentile_cont(0.75) within group (order by ${duration}) filter (where ${timed})`,
      max: sql<number | null>`max(${duration}) filter (where ${timed})`,
    })
    .from(responses)
    .where(responseFilterWhere(formId, filter, opts));
  return {
    firstSubmittedAt: (row?.firstSubmittedAt as Date | null | undefined) ?? null,
    lastWeek: row?.lastWeek ?? 0,
    durationSpread: row && row.timed >= 4
      ? { min: Number(row.min), p25: Number(row.p25), p75: Number(row.p75), max: Number(row.max) }
      : null,
  };
}

export interface ResponseTimelinePoint {
  date: string;
  label: string;
  count: number;
}

export interface ResponseTimeline {
  granularity: "day" | "week" | "month";
  points: ResponseTimelinePoint[];
}

function timelineLabel(granularity: ResponseTimeline["granularity"], iso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  if (granularity === "month") {
    return new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(date);
  }
  const formatted = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(date);
  return granularity === "week" ? `Week of ${formatted}` : formatted;
}

/**
 * Daily submission counts, rolled up to weekly/monthly once the form's
 * response history spans too long for one bar per day to stay readable —
 * the same day/week/month switch Histogram.tsx uses for date-answer fields.
 * Only days with at least one response are counted; there's no zero-fill for
 * quiet days, same convention as Histogram's own date bucketing.
 */
export async function responseTimeline(
  formId: string,
  filter: ResponseFilter,
  opts: { testMode?: boolean } = {},
): Promise<ResponseTimeline> {
  const day = sql<string>`to_char(date_trunc('day', ${responses.submittedAt}), 'YYYY-MM-DD')`;
  const rows = await db
    .select({ day, count: sql<number>`count(*)::int` })
    .from(responses)
    .where(responseFilterWhere(formId, filter, opts))
    .groupBy(day)
    .orderBy(day);

  if (rows.length === 0) return { granularity: "day", points: [] };

  const first = new Date(`${rows[0].day}T00:00:00Z`).getTime();
  const last = new Date(`${rows[rows.length - 1].day}T00:00:00Z`).getTime();
  const spanDays = (last - first) / (24 * 60 * 60 * 1000);
  const granularity: ResponseTimeline["granularity"] = spanDays <= 45 ? "day" : spanDays <= 180 ? "week" : "month";

  if (granularity === "day") {
    return { granularity, points: rows.map((row) => ({ date: row.day, label: timelineLabel("day", row.day), count: row.count })) };
  }

  const grouped = new Map<string, number>();
  for (const row of rows) {
    const bucketStart = new Date(`${row.day}T00:00:00Z`);
    if (granularity === "week") bucketStart.setUTCDate(bucketStart.getUTCDate() - bucketStart.getUTCDay());
    else bucketStart.setUTCDate(1);
    const key = bucketStart.toISOString().slice(0, 10);
    grouped.set(key, (grouped.get(key) ?? 0) + row.count);
  }
  const points = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, count]) => ({ date, label: timelineLabel(granularity, date), count }));
  return { granularity, points };
}

/** The Summary's status switcher counts: what "All" and "Suspected spam" each summarise, in the page's test-mode scope. */
export async function summaryStatusCounts(formId: string, opts: { testMode?: boolean } = {}): Promise<{ all: number; spam: number }> {
  const [row] = await db
    .select({
      all: sql<number>`count(*)::int`,
      spam: sql<number>`count(*) filter (where ${responses.suspectedSpam})::int`,
    })
    .from(responses)
    .where(responseFilterWhere(formId, { filter: "all" }, opts));
  return row ?? { all: 0, spam: 0 };
}
