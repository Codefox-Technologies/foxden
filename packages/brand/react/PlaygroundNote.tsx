import type { ComponentProps, ReactNode } from "react";
import { cx } from "./cx";
import { Icon } from "./icons";
import { Link } from "./Link";

/**
 * Not a warning and not a status: it never changes while the page is open, so it is a `role="note"`, never a live
 * region. `compact` keeps the whole sentence as its accessible name and tooltip. Hook-free, so a server component
 * renders it.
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
