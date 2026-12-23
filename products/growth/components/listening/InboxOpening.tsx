"use client";

import { useEffect, useState } from "react";
import { Drawer } from "@/packages/brand/react/Dialog";
import { ReviewPanel } from "@/packages/brand/react/ReviewQueue";
import { Skeleton, SkeletonText } from "@/packages/brand/react/Skeleton";
import { INBOX_COPY } from "@/lib/listening/inbox-words";
import "./inbox.css";

/** A press with a modifier key (a new tab) draws nothing. */
export function InboxOpening({ openId }: { openId: string | null }) {
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || !link.closest(".growth-inbox-page")) return;
      const url = new URL(link.href, window.location.href);
      const id = url.searchParams.get("open");
      if (url.pathname !== "/inbox" || !id) return;
      setPending(id);
    };
    // Capture: the row is a Next link, whose own handler takes the default before a bubbling listener hears
    // it.
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  // The real drawer has landed (or the list was left): the frame's work is done.
  useEffect(() => setPending(null), [openId]);
  if (!pending || pending === openId) return null;
  return (
    <Drawer open onClose={() => setPending(null)} aria-label={INBOX_COPY.title} size="lg" aria-busy="true">
      <ReviewPanel heading={INBOX_COPY.title} onClose={() => setPending(null)} keys={false}>
        <div className="growth-inbox-item growth-inbox-opening" aria-hidden="true">
          <div className="growth-inbox-who">
            <Skeleton width={40} height={40} />
            <SkeletonText lines={2} />
          </div>
          <Skeleton height={120} />
          <SkeletonText lines={3} />
        </div>
      </ReviewPanel>
    </Drawer>
  );
}
