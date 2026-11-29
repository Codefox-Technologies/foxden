"use client";

import { setShowAuthors, useShowAuthors } from "./show-authors-state";
import styles from "./ShowAuthors.module.css";

/** Show authors, on and off, as one quiet word in the page's byline beside History: no button of its own in the head. */
export function ShowAuthorsToggle({ pageId }: { pageId: string }) {
  const on = useShowAuthors(pageId);
  return (
    <button type="button" className={`lib-touch-link ${styles.toggle}`} aria-pressed={on} onClick={() => setShowAuthors(pageId, !on)}>
      {on ? "Hide authors" : "Show authors"}
    </button>
  );
}
