"use client";

import { SegmentError, type ErrorBoundaryProps } from "@/components/route-states";

/**
 * The densest page in the app: ten independent reads in one render — the deal,
 * its contacts, quotes, paper, tasks, timeline, the forecast card and the
 * prediction panel — and the page a rep sits on during a call. Under the
 * app-wide boundary a throw in any one panel said "something went wrong"
 * without saying it was this deal, so the rep could not tell whether the app
 * was down or the record was bad. This one says which, and that the rest of
 * the pipeline is fine.
 *
 * Board and list are unaffected by whatever this deal's panels did, so they are
 * the way out; `reset()` re-runs only this deal. The message it does not render
 * would carry the deal id and customer names.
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
