import { sql } from "drizzle-orm";
import { HEAD } from "@/lib/brand/head";
import { PLATFORM_OF_CLICK } from "@/lib/paid/clicks";
import type { DatasetDef } from "../datasets";
import type { Question } from "../query";
import { NUMBER } from "./common";

export const ADS_DATASET_REFUSE = {
  grouped: "The Ads dataset answers grouped only: it counts answers, clicks and audience runs, and never lists one person's.",
} as const;

const clickPlatform = sql`CASE ac.kind ${sql.join(
  Object.entries(PLATFORM_OF_CLICK).map(([kind, platform]) => sql`WHEN ${kind} THEN ${platform}`),
  sql` `,
)} END`;

/**
 * Ads, for managers only (the revenue eye), counted. Who is in an audience at a platform (`ad_audience_people`) is
 * never read. Grouped only, so no answer is a person's row.
 */
export const adsDataset: DatasetDef = {
  id: "ads",
  name: "Ads",
  about: "People's yes or no to ads, ad clicks, and what each audience run added and removed, counted: for people with the revenue eye.",
  rowWords: `One row a person's answer about ads (on the day they gave it), an ad click ${HEAD.name} kept, or an audience run: counted, never listed.`,
  personLevel: false,
  manageOnly: true,
  from: sql`(
      SELECT 'answer'::text AS kind, ap.contact_id AS id, ap.since AS at, NULL::text AS platform, ap.answer, NULL::text AS audience_id, NULL::text AS outcome, NULL::int AS added, NULL::int AS removed
        FROM ad_permissions ap
      UNION ALL
      SELECT 'click', ac.id, ac.seen_at, ${clickPlatform}, NULL, NULL, NULL, NULL, NULL FROM ad_clicks ac
      UNION ALL
      SELECT 'run', ar.id, ar.started_at, aa.platform, NULL, ar.audience_id, ar.outcome, ar.added, ar.removed
        FROM ad_audience_runs ar LEFT JOIN ad_accounts aa ON aa.id = ar.account_id
    ) x
    LEFT JOIN ad_audiences au ON au.id = x.audience_id`,
  time: { at: sql`x.at` },
  dayLabel: "Day",
  key: sql`(x.kind || ':' || x.id)`,
  columns: [
    { id: "kind", label: "What", type: "text", expr: sql`x.kind`, group: true, values: ["answer", "click", "run"] },
    { id: "platform", label: "Platform", type: "text", expr: sql`x.platform`, group: true },
    { id: "answer", label: "Yes or no to ads", type: "text", expr: sql`x.answer`, group: true, values: ["yes", "no"] },
    { id: "audience", label: "Audience", type: "text", expr: sql`au.name`, key: sql`au.id`, group: true },
    { id: "outcome", label: "How the run went", type: "text", expr: sql`x.outcome`, group: true, values: ["done", "partial", "failed", "guarded"] },
    { id: "added", label: "Added", type: "number", expr: sql`x.added`, aggs: NUMBER },
    { id: "removed", label: "Removed", type: "number", expr: sql`x.removed`, aggs: NUMBER },
  ],
  starts: { columns: ["day", "kind", "platform"], sort: "day" },
  check: (q: Question) => (q.groupBy.length === 0 ? ADS_DATASET_REFUSE.grouped : null),
};
