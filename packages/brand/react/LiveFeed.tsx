"use client";

import { useRef, type ComponentProps, type ReactNode } from "react";
import { cx } from "./cx";

/**
 * The product owns the clock and the data: pass entries newest first, each with an id that stays the same. Keep it
 * short (five is plenty). Only an entry that arrives after the card is drawn slides in. `floating` sets it over a
 * canvas.
 */
export interface LiveFeedEntry {
  /** Stays the same for one entry, so a new one is told apart from the ones already drawn. */
  id: string;
  /** When it happened, as written ("08:19"). */
  at: ReactNode;
  /** Who did it, in bold ("Nina Hale"). */
  who: ReactNode;
  /** What they did ("opened Email 1"). */
  what: ReactNode;
}

export interface LiveFeedProps extends Omit<ComponentProps<"aside">, "children" | "title"> {
  /** The entries, newest first. */
  entries: readonly LiveFeedEntry[];
  /** The bold word beside the live dot; defaults to "Live". */
  title?: ReactNode;
  /** The line after it ("people moving through"). */
  line?: ReactNode;
  /** The card's accessible name; defaults to its title and line in words. */
  label?: string;
  /** Set over a canvas, at its top left corner, instead of in the flow. */
  floating?: boolean;
  /** The most entries drawn; defaults to 5. */
  max?: number;
}

/** A small live card of the latest entries, a new one sliding in on the species' wash. */
export function LiveFeed({ entries, title = "Live", line, label, floating, max = 5, className, ...props }: LiveFeedProps) {
  // The entries drawn first stay still: only one that arrives afterwards slides in.
  const first = useRef<Set<string> | null>(null);
  if (first.current === null) first.current = new Set(entries.map((e) => e.id));
  const shown = entries.slice(0, Math.max(0, max));
  const name = label ?? [typeof title === "string" ? title : "Live", typeof line === "string" ? line : null].filter(Boolean).join(": ");
  return (
    <aside {...props} className={cx("fx-feed", className)} data-floating={floating || undefined} aria-label={name}>
      <div className="fx-feed-head">
        <i className="fx-feed-dot" aria-hidden="true" />
        <b>{title}</b>
        {line != null && <span>{line}</span>}
      </div>
      <ol className="fx-feed-list" aria-live="polite" aria-relevant="additions">
        {shown.map((entry) => (
          <li key={entry.id} className="fx-feed-entry" data-new={first.current!.has(entry.id) ? undefined : true}>
            <span className="fx-feed-at">{entry.at}</span>
            <span><b>{entry.who}</b> {entry.what}</span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
