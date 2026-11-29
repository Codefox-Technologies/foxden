"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Keeps the Call Activity list live while calls are still transcribing/analyzing:
 * re-fetches the server component every 15s so the progress chips advance to
 * "Ready" on their own — Bastian doesn't have to reload or open Settings. Mounts
 * only when something is actually in flight, and is a no-op otherwise, so a
 * settled page never polls.
 */
export function CallListRefresher({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), 15_000);
    return () => clearInterval(id);
  }, [active, router]);
  return null;
}
