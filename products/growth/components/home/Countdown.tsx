"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { countdownWords, useCountdown } from "@/packages/brand/react/NextOut";

/** At zero the page is read again, so what went out moves on and the next takes its place. */
export function Countdown({ at, now }: { at: string; now: string }) {
  const router = useRouter();
  const left = useCountdown(at, now);
  const gone = left !== null && left <= 0;
  useEffect(() => {
    if (!gone) return;
    const timer = setTimeout(() => router.refresh(), 4000);
    return () => clearTimeout(timer);
  }, [gone, router]);
  return <span className="growth-countdown">{gone ? "Going out now" : `In ${countdownWords(left ?? 0)}`}</span>;
}
