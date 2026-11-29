"use client";

import { useEffect } from "react";

/** Writes the Overview's period into its cookie, so leaving and coming back keeps it (`overviewWindow` reads it). */
export function RememberPeriod({ name, value }: { name: string; value: string }) {
  useEffect(() => {
    document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`;
  }, [name, value]);
  return null;
}
