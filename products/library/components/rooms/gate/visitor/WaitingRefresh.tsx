"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * The page asks again every 15 seconds while it is on screen, and at once when it comes back. Fetching a
 * room's page records nothing, and a page that waits mounts no tracker.
 */
const WAIT_MS = 15_000;

export function WaitingRefresh({ everyMs = WAIT_MS }: { everyMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const ask = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const timer = setInterval(ask, everyMs);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [router, everyMs]);
  return null;
}
