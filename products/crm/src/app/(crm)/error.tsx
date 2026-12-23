"use client";

import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

/**
 * Catches throws from server components and from the server actions that return nothing. Never shows
 * `error.message` (`SegmentError`).
 */
export default function CrmError(props: ErrorBoundaryProps) {
  return (
    <SegmentError
      {...props}
      title="Something went wrong"
      hint="We could not load that. Try again. If it keeps happening, send this reference to engineering."
      links={[{ href: "/", label: "Back to the Overview" }]}
    />
  );
}
