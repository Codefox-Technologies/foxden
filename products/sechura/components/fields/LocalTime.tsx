"use client";

import { useSyncExternalStore } from "react";
import { clockTime, formatDateTime } from "@codefox/shared/format/index.ts";

// All visible clocks share one minute tick. No time is printed during server rendering.
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
const minute = () => Math.floor(Date.now() / 60_000);
const server = () => null;
function subscribe(fn: () => void) {
  listeners.add(fn);
  if (!timer) timer = setInterval(() => listeners.forEach((f) => f()), 1000);
  return () => {
    listeners.delete(fn);
    if (!listeners.size && timer) { clearInterval(timer); timer = null; }
  };
}

const still = () => () => {};
/** False on the server and while the page takes over from it, true after: what depends on the reader's zone waits for this. */
export const useInBrowser = () => useSyncExternalStore(still, () => true, () => false);

/** The server doesn't know it, so it writes UTC and the browser puts it right at once. */
export function LocalMoment({ at }: { at: string }) {
  return <>{formatDateTime(at, useInBrowser() ? {} : { timeZone: "UTC" })}</>;
}

export function LocalTime({ zone, clock }: { zone: string; clock?: "12h" | "24h" }) {
  const now = useSyncExternalStore(subscribe, minute, server);
  const city = zone.split("/").at(-1)?.replaceAll("_", " ");
  return <span title={zone}>{now !== null && clockTime(new Date(now * 60_000), { timeZone: zone, locale: clock === "12h" ? "en-US" : "en-GB" })} {city}</span>;
}
