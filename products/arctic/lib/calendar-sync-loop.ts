import { runEvery, type EveryLoop } from "@codefox/shared/jobs/every";
import { runCalendarSync } from "./sync";

/**
 * The calendar tick (lib/sync.ts's `runCalendarSync`: import, auto-join
 * dispatch, the stuck-meeting reconciliation) runs from the app itself, every
 * minute, on every install. It used to need a host cron calling
 * `/api/cron/calendar-sync`, which only `foxden init` installed: an Arctic
 * installed any other way never synced a calendar and never auto-joined.
 *
 * The route stays, so a box whose host cron still calls it keeps working, and
 * both triggers go through {@link calendarSyncTick}: one run at a time in this
 * process, and none within {@link MIN_GAP_MS} of the last start. That gap is
 * over half a minute, so with a per-minute cron and the per-minute loop both
 * live, whichever comes first in a minute runs and the other stands down,
 * however their phases line up. A second process (there is one
 * app container) is still safe: dispatch claims each meeting in the database.
 */

type SyncResult = Awaited<ReturnType<typeof runCalendarSync>>;

/** How often the app runs the tick itself. */
export const LOOP_EVERY_MS = 60_000;
/** A tick this soon after the last start, from either trigger, stands down. */
export const MIN_GAP_MS = 45_000;

/**
 * On globalThis: Next bundles route handlers and instrumentation separately,
 * each with its own copy of this module, and the gate has to be one.
 */
const globalForTick = globalThis as unknown as {
  __arcticCalendarSync?: { running: boolean; lastStartedAt: number; loop: EveryLoop | null };
};

function state() {
  return (globalForTick.__arcticCalendarSync ??= { running: false, lastStartedAt: 0, loop: null });
}

function skipped(): SyncResult {
  return {
    connections: 0,
    created: 0,
    updated: 0,
    cancelled: 0,
    dispatched: 0,
    reconciled: 0,
    photosRefreshed: 0,
    errors: [],
    skipped: true,
  };
}

/** Run the calendar tick unless one is running or one started under {@link MIN_GAP_MS} ago. */
export async function calendarSyncTick(
  now: number = Date.now(),
  run: () => Promise<SyncResult> = runCalendarSync,
): Promise<SyncResult> {
  const s = state();
  if (s.running || now - s.lastStartedAt < MIN_GAP_MS) return skipped();
  s.running = true;
  s.lastStartedAt = now;
  try {
    return await run();
  } finally {
    s.running = false;
  }
}

/** Start the per-minute loop, once per process (instrumentation.ts). */
export function startCalendarSyncLoop(): void {
  const s = state();
  if (s.loop) return;
  s.loop = runEvery(
    async () => {
      const result = await calendarSyncTick();
      for (const error of result.errors) console.warn(`[calendar-sync] ${error}`);
    },
    {
      everyMs: LOOP_EVERY_MS,
      unref: true,
      onError: (err) => console.error("[calendar-sync] tick failed:", err instanceof Error ? err.message : err),
    },
  );
}
