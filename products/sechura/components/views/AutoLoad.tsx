"use client";

import { useEffect } from "react";

/** Once per section. The virtualiser draws a section's row only when it scrolls near the view. */
const autoLoaded = new Set<string>();
export function AutoLoad({ sk, load }: { sk: string; load: () => void }) {
  useEffect(() => {
    if (autoLoaded.has(sk)) return;
    autoLoaded.add(sk);
    load();
    // Another board (or a re-grouped one) may reuse the key: forget it once this row goes.
    return () => { autoLoaded.delete(sk); };
  }, [sk]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
