import { runEvery, type EveryLoop } from "@codefox/shared/jobs/every";
import { runCalendarSync } from "./sync";

/**
 * The loop and the cron route both go through {@link calendarSyncTick}: one run at a time, and none within
 * {@link MIN_GAP_MS} of the last start, so an install with both runs once a minute. A second process is still
 * safe: dispatch claims each meeting in the database.
 */

type SyncResult = Awaited<ReturnType<typeof runCalendarSync>>;

const LOOP_EVERY_MS = 60_000;
const MIN_GAP_MS = 45_000;

/** On globalThis: Next bundles route handlers and instrumentation separately, and the gate has to be one. */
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
    errors: [],
    skipped: true,
  };
}

/** Stands down when one is running or started under {@link MIN_GAP_MS} ago. */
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
