"use client";

import { useTranslations } from "next-intl";
import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

// The tabs the bar shows, as links rather than as the page's `SHOWN_TABS`: that module
// pulls in the business-day calendar, which has no business in a client bundle
// for the sake of five nouns. A tab added there and not here costs one link on
// an error screen, which is the cheapest drift in the app. The names are the
// tab bar's own catalogue entries, so "Leads" says this instance's word.
const TABS = ["overview", "leads", "calls", "cycle", "engagement"] as const;

/**
 * Reports is one tab at a time, each tab its own set of queries behind its own
 * Suspense boundary. The failures are per-tab — Engagement reads a rollup table
 * that a job may not have written yet, Calls bounds two queries on dates a
 * person typed — so a bad custom date range on Calls should not read as "the
 * CRM is down". This one says it was the report, and offers every tab —
 * the one that failed as well, because a plain anchor back to it is a retry.
 *
 * Every tab is the same pathname, `/reports`, which is exactly the navigation
 * a `<Link>` cannot clear an error boundary with — `SegmentError` renders its
 * links as plain anchors for this file above all.
 */
export default function ReportsError(props: ErrorBoundaryProps) {
  const t = useTranslations("reports.tabs");
  return (
    <SegmentError
      {...props}
      scope="reports"
      title="That report could not be built"
      hint="The other tabs are unaffected. If a date range or a filter caused it, try one of these; if it keeps happening, send this reference to engineering."
      links={TABS.map((tab) => ({ href: `/reports?tab=${tab}`, label: t(tab) }))}
    />
  );
}
