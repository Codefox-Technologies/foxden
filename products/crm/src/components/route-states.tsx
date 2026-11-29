"use client";

import { PageHeader } from "@brand/react/feedback";
import { useRecordWords } from "@/components/record-words";
import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { buttonClass } from "@brand/react/controls";
import { RouteError } from "@brand/react/Notice";
import { Fox, type FoxMoment } from "@brand/react/Fox";
import { HeadBand } from "@brand/react/Frame";
import { useReloadOnStaleBuild } from "@/components/stale-build";

/**
 * The screens a route shows instead of itself: an error boundary and a 404,
 * drawn once. Every `error.tsx` and `not-found.tsx` in the CRM is a thin
 * wrapper round one of these that passes its own title, hint and ways out.
 * Thirteen of them had copied `(crm)/error.tsx` line for line, and the copies
 * were already disagreeing on how the fox was named and on whether the links
 * wrap.
 *
 * What a segment boundary adds over `(crm)/error.tsx` is wording and a
 * destination, not structure: the app-wide one already sits inside the
 * `(crm)` layout and keeps the sidebar. A segment's own copy can say what
 * failed and point at its own list, so one bad record does not read as "the
 * CRM is down". Settings is the exception that also gains structure —
 * `settings/layout.tsx` draws a nav, and a boundary under it keeps that nav.
 */

/** A way out: where it goes and what it says. */
type RouteLink = { href: string; label: string };

/** What Next hands every `error.tsx`. */
export type ErrorBoundaryProps = { error: Error & { digest?: string }; reset: () => void };

const QUIET_LINK = "font-medium text-muted-foreground hover:text-foreground";


/** The frame every CRM page draws: 1360px wide, centred in the main column. */
const PAGE_FRAME = "mx-auto w-full max-w-[1360px]";

/** The page's head band with the state's title, where the page's own title was. */
function bandHead(title: string) {
  return (
    <HeadBand composition="collection">
      {/* At the top of the row on a phone, where a list's title is: the
          head is 44px tall there and centred it 7px lower (Corwin). */}
      <PageHeader title={title} className="[&_.fx-page-head-text]:max-sm:self-start" />
    </HeadBand>
  );
}

function RouteState({
  moment,
  title,
  hint,
  head,
  className = PAGE_FRAME,
  children,
}: {
  moment: FoxMoment;
  title: string;
  hint: string;
  /**
   * The header row, when it is not a page's. Settings draws its screen's own
   * (the icon, the name) beside its menu.
   */
  head?: ReactNode;
  /**
   * The frame. The default is the page frame every CRM screen sits in; the
   * quote document has its own, narrower and with no shell gutter.
   */
  className?: string;
  children: ReactNode;
}) {
  // In the frame of the page it replaces (Corwin): the title where the
  // page's title was, on the header row, and the rest where its content was,
  // in the empty state a list draws when it has nothing to show. It used to
  // sit 80px down in a 448px column centred in the main area, so every error
  // and 404 jumped away from where the page had been.
  return (
    <div className={className}>
      {head ?? bandHead(title)}
      {/* The suite's empty state (`.fx-empty`), drawn here rather than through
          `EmptyState`, whose module takes `next/link` along into every test
          that renders one of these. */}
      <div className="fx-empty">
        <Fox moment={moment} className="fx-empty-fox" />
        <p className="fx-empty-hint">{hint}</p>
        <div className="fx-empty-action flex-wrap items-center gap-x-4 gap-y-2 text-sm">{children}</div>
      </div>
    </div>
  );
}

/**
 * An error boundary's screen.
 *
 * It renders none of `error` but the digest. Next hands over a digest and, in
 * development, a message; the messages that get here are Postgres errors,
 * record ids, customer names and integration tokens. The digest is logged
 * server-side by Next, which is where anyone debugging this should look — and
 * it is shown here too, because a rep reading it out to an engineer is the
 * fastest path from "it broke" to the right log line. The `console.error` is
 * for whoever has the devtools open; Next redacts the message client-side in
 * production.
 *
 * The links are plain `<a href>`, not `<Link>`, on purpose. Next's boundary
 * clears its error only when the PATHNAME changes (`error-boundary.js`,
 * `getDerivedStateFromProps`, fed by a pathname that excludes the query). A
 * client navigation to a URL that differs only in its query — the five
 * Reports tabs are all `/reports?tab=` — or back to the page that threw
 * ("Settings overview" from /settings, "My Week" from /) fetches the new page
 * underneath and leaves the error on screen over it. A document load unmounts
 * the boundary with everything else, so every link here really leaves. Calling
 * `reset()` beside `router.push` also works, but only when both land in one
 * transition, and an error screen is the wrong place to depend on ordering.
 */
export function SegmentError({
  error,
  reset,
  scope,
  title,
  hint,
  links,
  head,
  className,
}: ErrorBoundaryProps & {
  /** Names the boundary in the console line, e.g. "deal page". */
  scope?: string;
  title: string;
  hint: string;
  links: readonly RouteLink[];
  head?: ReactNode;
  className?: string;
}) {
  useReloadOnStaleBuild(error);
  useEffect(() => {
    console.error(scope ? `[crm] ${scope} render error:` : "[crm] render error:", error);
  }, [error, scope]);

  const w = useRecordWords();
  // The library's route error (promoted from this file): the fox, the hint, the safe digest, Try again
  // and the exits as document links, which is what clears Next's boundary. Fennec keeps the page's own
  // head band where the page's title was, and the workspace's words.
  return (
    <RouteError title={w(title)} hint={w(hint)} error={error} reset={reset}
      links={links.map(({ href, label }) => ({ href, label: w(label) }))}
      head={head ?? bandHead(w(title))} className={className ?? PAGE_FRAME} />
  );
}

/**
 * A 404's screen. The first link is the primary action — almost always the
 * record's own list, which is where its successor or its neighbours are.
 *
 * These stay `<Link>`: a not-found boundary also clears only on a pathname
 * change, and every link a 404 here offers goes to a DIFFERENT pathname from
 * the one that 404'd — a record page links to its list, never to itself. That
 * holds even when the list 404s too (a module switched off throws `notFound()`
 * from `/partners` as well as from `/partners/[id]`): the pathname still
 * changes, so the boundary resets and the list renders its own 404.
 */
export function RecordNotFound({
  title,
  hint,
  links: [primary, ...rest],
  action,
  className,
}: {
  title: string;
  hint: string;
  links: readonly [RouteLink, ...RouteLink[]];
  /** A button that undoes what put the page here (a switched-off page's Show for the team), drawn first; the links are then quiet. */
  action?: ReactNode;
  className?: string;
}) {
  // Written in the code, so said in the workspace's words here (Talentbridge).
  const w = useRecordWords();
  return (
    <RouteState moment="notFound" title={w(title)} hint={w(hint)} className={className}>
      {action}
      <Link href={primary.href} className={action ? QUIET_LINK : buttonClass({ variant: "primary" })}>
        {w(primary.label)}
      </Link>
      {rest.map(({ href, label }) => (
        <Link key={href} href={href} className={QUIET_LINK}>
          {w(label)}
        </Link>
      ))}
    </RouteState>
  );
}
