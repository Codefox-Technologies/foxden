"use client";

import { useEffect, useRef } from "react";
import { modalOpen } from "./keys";

/**
 * One window keydown listener. The handler always sees the latest closure;
 * the listener itself is attached once. Stands down while a modal owns focus
 * unless `inModal` is set.
 */
export function useKeydown(
  handler: (event: KeyboardEvent) => void,
  { enabled = true, inModal = false, capture = false }: { enabled?: boolean; inModal?: boolean; capture?: boolean } = {},
): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (!inModal && modalOpen()) return;
      ref.current(event);
    };
    window.addEventListener("keydown", onKey, capture);
    return () => window.removeEventListener("keydown", onKey, capture);
  }, [enabled, inModal, capture]);
}
