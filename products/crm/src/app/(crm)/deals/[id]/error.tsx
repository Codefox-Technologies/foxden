"use client";

import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

/**
 * Says it is this deal that failed, not the app. Never render the message: it would carry the deal id and
 * customer names.
 */
export default function DealError(props: ErrorBoundaryProps) {
  return (
    <SegmentError
      {...props}
      scope="deal page"
      title="This opportunity could not load"
      hint="The record is fine: one of the panels on it failed to draw. Your other opportunities are unaffected. If it keeps happening, send this reference to engineering."
      links={[
        { href: "/deals", label: "All opportunities" },
        { href: "/", label: "Overview" },
      ]}
    />
  );
}
