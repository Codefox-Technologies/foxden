import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { Link } from "./Link";

/**
 * The playground note: the standing, friendly "you are in a sandbox" card of the
 * Foxden playground, in a rail's foot or above a page. It is not a warning and
 * it is not a status: it never changes while the page is open, so it is a
 * `role="note"` and never a live region. Calm by design: a quiet "Playground"
 * pill with a sparkle, one short friendly line, and a muted second line for the
 * limit the product adds.
 *
 * `compact` is the same note as one round icon, for a rail collapsed to its
 * 72px column; the whole sentence is its accessible name and its tooltip.
 *
 * Over `css/kit/feedback.css`; hook-free, so a server component renders it. It
 * reads only chassis roles, so it sits on a light page and on the dark rail alike.
 */
export interface PlaygroundNoteProps extends Omit<ComponentProps<"div">, "title" | "role" | "aria-live"> {
  /** The pill's word; defaults to "Playground". */
  label?: string;
  /** The muted second line: the limit this product adds (a notetaker's length, who a document may go to). */
  detail?: ReactNode;
  /** Where "All playground apps" leads. Omitted, no link is drawn. */
  href?: string;
  /** The link's words; defaults to "All playground apps". */
  linkLabel?: string;
  /** One round icon instead of the card, for a collapsed rail. */
  compact?: boolean;
  /** The compact icon's accessible name and tooltip, as one plain sentence; defaults to the label. */
  name?: string;
}

/** A calm standing note that says "you are in the playground". The children are its one friendly line. */
export function PlaygroundNote({ label = "Playground", detail, href, linkLabel = "All playground apps", compact = false, name, className, children, ...props }: PlaygroundNoteProps) {
  if (compact) {
    const sentence = name ?? label;
    return <div {...props} className={cx("fx-playground-note", "fx-playground-note-compact", className)} role="note" aria-label={sentence} title={sentence}>
      <Icon name="sparkles" />
    </div>;
  }
  return <div {...props} className={cx("fx-playground-note", className)} role="note">
    <p className="fx-playground-note-label"><Icon name="sparkles" size={14} />{label}</p>
    {children != null && <p className="fx-playground-note-body">{children}</p>}
    {detail != null && <p className="fx-playground-note-detail">{detail}</p>}
    {href != null && <Link className="fx-playground-note-link" href={href} standalone>{linkLabel}</Link>}
  </div>;
}
