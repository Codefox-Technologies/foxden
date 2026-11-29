"use client";

import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

/**
 * The dashboard is one render over a dozen independent aggregates — revenue
 * KPIs, forecast by month, pipeline by stage, top of funnel, target progress,
 * prediction accuracy, the riskiest deals and the team narrative — so any one
 * of them throwing loses all of them. The app-wide boundary would say only
 * "something went wrong", for a number the reader did not come for.
 *
 * It is also the one page whose figures have a second home: Reports answers
 * most of the same questions from the same tables, so this boundary can offer
 * somewhere real to go, which the app-wide one cannot.
 */
export default function DashboardError(props: ErrorBoundaryProps) {
  return (
    <SegmentError
      {...props}
      scope="dashboard"
      title="The dashboard could not be built"
      hint="One of its figures failed, and it draws them together. Reports covers most of the same ground in the meantime. If this keeps happening, send this reference to engineering."
      links={[
        // /dashboard redirects to a chosen default, so a broken default needs the built-in by name.
        { href: "/dashboard?view=overview", label: "Sales overview" },
        { href: "/reports", label: "Reports" },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
