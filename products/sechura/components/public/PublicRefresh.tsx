"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";

/** No live stream to public links. */
export function PublicRefresh({ seconds, record, cursor }: { seconds: number; cursor?: string; record: number | null }) {
  const router = useRouter();
  // Move to the opened card and back to the same link on close, but leave focus alone when the minute refresh
  // delivers the same record.
  const previous = useRef<{ record: number | null; cursor?: string }>({ record: null, cursor });
  useEffect(() => {
    const last = previous.current;
    previous.current = { record, cursor };
    const target = record !== null ? "record"
      : cursor !== last.cursor ? "rows"
      : last.record !== null ? `row-${last.record}` : null;
    if (target) document.getElementById(target)?.focus();
  }, [record, cursor]);

  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}
