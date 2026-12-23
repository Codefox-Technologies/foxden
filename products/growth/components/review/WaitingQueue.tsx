"use client";

import { useRef, useState, type ReactNode } from "react";
import { SectionHead } from "@/packages/brand/react/Frame";
import { ReviewQueue, type ReviewQueueItem } from "@/packages/brand/react/ReviewQueue";
import { folded, useHeld } from "./held";

/**
 * A row someone has just let go folds away and stays gone while its Undo window runs. With `limit`, "All
 * N" opens the rest in place.
 */
export function WaitingQueue({ items, label, head, goLabel, emptyTitle, emptyHint, limit, pageKeys }: { items: ReadonlyArray<ReviewQueueItem & { id: string }>; label: string; head: { title: string; actions?: ReactNode }; goLabel?: string; emptyTitle?: string; emptyHint?: string; limit?: number; /** The page's J and K reach this queue (the one whose key hint is shown). */ pageKeys?: boolean }) {
  const { held, folding } = useHeld();
  const [all, setAll] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const shown = items.filter((i) => !held.has(i.id) || folding === i.id);
  const cut = !all && limit !== undefined && shown.length > limit;
  const more = () => {
    setAll(true);
    // The first row it brought takes the focus, so a keyboard carries on where the list grew.
    requestAnimationFrame(() => list.current?.querySelectorAll<HTMLElement>(".fx-review-row")[limit ?? 0]?.focus());
  };
  return (
    <>
      <SectionHead
        title={head.title}
        count={shown.length || undefined}
        actions={
          head.actions || cut ? (
            <>
              {head.actions}
              {cut ? (
                <button type="button" className="growth-section-link growth-waiting-all" onClick={more}>
                  All {shown.length.toLocaleString("en-GB")}
                </button>
              ) : null}
            </>
          ) : undefined
        }
      />
      <div ref={list}>
        <ReviewQueue items={cut ? shown.slice(0, limit) : shown} label={label} resolving={folding} onResolved={folded} goLabel={goLabel} emptyTitle={emptyTitle} emptyHint={emptyHint} pageKeys={pageKeys} />
      </div>
    </>
  );
}
