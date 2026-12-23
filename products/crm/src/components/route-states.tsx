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
 * Every `error.tsx` and `not-found.tsx` in the CRM is a thin wrapper round one of these, so its words can
 * say what failed and point at its own list.
 */

type RouteLink = { href: string; label: string };

export type ErrorBoundaryProps = { error: Error & { digest?: string }; reset: () => void };

const QUIET_LINK = "font-medium text-muted-foreground hover:text-foreground";


const PAGE_FRAME = "mx-auto w-full max-w-[1360px]";

function bandHead(title: string) {
  return (
    <HeadBand composition="collection">
      {/* On a phone the head is 44px tall and would centre the title 7px lower than a list's. */}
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
  /** The header row, when it is not a page's (Settings draws its screen's own). */
  head?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  // In the frame of the page it replaces, so nothing jumps.
  return (
    <div className={className}>
      {head ?? bandHead(title)}
      <div className="fx-empty">
        <Fox moment={moment} className="fx-empty-fox" />
        <p className="fx-empty-hint">{hint}</p>
        <div className="fx-empty-action flex-wrap items-center gap-x-4 gap-y-2 text-sm">{children}</div>
      </div>
    </div>
  );
}

/**
 * Renders none of `error` but the digest: the messages that get here are Postgres errors, record ids,
 * customer names and integration tokens.
 * The links are plain `<a href>`, not `<Link>`: Next's boundary clears only when the PATHNAME changes, so
 * a navigation that differs only in its query leaves the error on screen. A document load unmounts it.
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
  // The exits are document links, which is what clears Next's boundary.
  return (
    <RouteError title={w(title)} hint={w(hint)} error={error} reset={reset}
      links={links.map(({ href, label }) => ({ href, label: w(label) }))}
      head={head ?? bandHead(w(title))} className={className ?? PAGE_FRAME} />
  );
}

/**
 * These stay `<Link>`: a not-found boundary also clears only on a pathname change, and every link a 404
 * offers goes to a DIFFERENT pathname.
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
  action?: ReactNode;
  className?: string;
}) {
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
