"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Apart from the drag library, so a surface can use it without loading one. */
export function useSettle(ms = 520) {
  const [id, setId] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const settle = useCallback((next: string) => {
    setId(null);
    if (timer.current) clearTimeout(timer.current);
    requestAnimationFrame(() => setId(next)); // the same id again restarts its animation
    timer.current = setTimeout(() => setId(null), ms);
  }, [ms]);
  return [id, settle] as const;
}
