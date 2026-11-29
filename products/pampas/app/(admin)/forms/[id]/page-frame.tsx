import "./page-frame.css";
import type { ReactNode } from "react";
import { CardBody, CardHeader } from "@/packages/brand/react/Card";
import { Card } from "@/packages/brand/react/controls";
import { Fox } from "@/packages/brand/react/Fox";
import { DetailLayout } from "@/packages/brand/react/Layouts";

/**
 * The working width of a form's own pages (Logic, Share, Destinations, Versions) and of Activity, gutters
 * included. The body is centred in it and the HeadBand takes the same value, so the title starts on the
 * body's edge at every width. Wide enough that a 1440 screen reads full: a reading column and a side
 * column of what the page knows.
 */
export const PAGE_WIDTH = "calc(1240px + 2 * var(--fx-page-px))";

/**
 * A page's body: centred, over a faint den-paper grid, with the side column (`aside`) beside the work.
 * Under 1024px, or a container under 720px, DetailLayout stacks the aside below the main column.
 */
export function PageBody({ children, aside, asideTitle }: { children: ReactNode; aside?: ReactNode; asideTitle?: string }) {
  return (
    <div className="pmps-page" style={{ maxWidth: PAGE_WIDTH }}>
      {aside ? (
        <DetailLayout asideTitle={asideTitle ?? "At a glance"} asideTitleHidden main={children} aside={aside} />
      ) : children}
    </div>
  );
}

/**
 * A card in the side column. The first one on a page carries the fox, perched on its top edge: it peeks
 * once, and flips whenever a success toast lands (one celebrating fox per screen; the rail has none).
 */
export function Glance({
  title,
  figure,
  count,
  subtitle,
  fox = false,
  children,
}: {
  title: string;
  /** The card's headline number, with its words. */
  figure?: ReactNode;
  /** A small count beside the title, for a card that is not the page's headline. */
  count?: ReactNode;
  subtitle?: ReactNode;
  fox?: boolean;
  children?: ReactNode;
}) {
  return (
    <Card className={fox ? "pmps-glance pmps-glance-fox" : "pmps-glance"}>
      {fox ? <Fox moment="perched" celebrates size={64} className="pmps-glance-perch" /> : null}
      <CardHeader title={title} figure={figure} count={count} subtitle={subtitle} as="h3" ruled={children != null} />
      {children != null ? <CardBody size="sm">{children}</CardBody> : null}
    </Card>
  );
}

/** One line of a side card: a word, then its value at the trailing edge. */
export function GlanceRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="pmps-glance-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function GlanceList({ children, label }: { children: ReactNode; label?: string }) {
  return <dl className="pmps-glance-list" aria-label={label}>{children}</dl>;
}
