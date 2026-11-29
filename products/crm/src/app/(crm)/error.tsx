"use client";

import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

/**
 * The CRM's error boundary.
 *
 * There wasn't one. `src/app/portal/error.tsx` covered the partner-facing half
 * of the app and nothing covered this half, so any throw out of a server
 * component or one of the ~37 `Promise<void>` server actions — which have no
 * try/catch by design, because they have nowhere to return a message to — took
 * the whole route down to Next's default error screen: no sidebar, no way back,
 * and in production no explanation either.
 *
 * It sits inside the `(crm)` layout, so the sidebar stays and the person is
 * still somewhere rather than nowhere. What it renders, and why none of it is
 * `error.message`, is `SegmentError`'s (components/route-states.tsx).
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
