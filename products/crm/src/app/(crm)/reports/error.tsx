"use client";

import { useTranslations } from "next-intl";
import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

// Links rather than the page's `SHOWN_TABS`: that module pulls the business-day calendar into the client
// bundle.
const TABS = ["overview", "leads", "calls", "cycle", "engagement"] as const;

/**
 * Failures are per tab, so this offers every tab, the failed one as a retry. They are plain anchors: every
 * tab is the same pathname, which a `<Link>` cannot clear an error boundary with.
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
