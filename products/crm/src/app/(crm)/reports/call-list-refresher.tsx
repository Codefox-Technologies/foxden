"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-fetches every 15s only while a call is transcribing or analysing, so a settled page never polls. */
export function CallListRefresher({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => router.refresh(), 15_000);
    return () => clearInterval(id);
  }, [active, router]);
  return null;
}
