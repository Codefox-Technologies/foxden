import "server-only";
import { getAppSecretSync, setAppSecret } from "./db";
import { checkForUpdate, type UpdateCheck } from "./updates";
import { requestUpdate, updaterConfigured, updaterStatus, type UpdaterJournal } from "./updater-client";

/**
 * Off by default: a restart in the middle of a call drops the notetaker out of it. `ARCTIC_AUTO_UPDATE=1` in
 * .env only seeds the stored choice.
 */

const KEY = "ARCTIC_AUTO_UPDATE";
const FIRST_TICK_MS = 5 * 60_000;
const TICK_MS = 60 * 60_000;

export function autoUpdateEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const stored = getAppSecretSync(KEY);
  if (stored !== null) return stored === "1";
  return env.ARCTIC_AUTO_UPDATE?.trim() === "1";
}

/** Stores "0" rather than deleting, so turning it off beats a .env that says 1. */
export async function setAutoUpdate(on: boolean): Promise<void> {
  await setAppSecret(KEY, on ? "1" : "0");
}

const BUSY: UpdaterJournal["state"][] = [
  "starting",
  "pulling",
  "snapshotting",
  "applying",
  "verifying",
  "rolling-back",
  "restoring-db",
];

// This tag did not take: trying it again every hour would restart the app into the same failure. The next
// published build is tried, or an admin presses the button.
const GAVE_UP: UpdaterJournal["state"][] = ["rolled-back", "rollback-failed", "interrupted", "failed"];

/** null: nothing to update to. */
function decideAutoUpdate(check: UpdateCheck, journal: UpdaterJournal | null): string | null {
  if (check.state !== "available") return null;
  if (journal && BUSY.includes(journal.state)) return null;
  if (journal?.tag === check.latest && GAVE_UP.includes(journal.state)) return null;
  return check.latest;
}

async function runAutoUpdateTick(): Promise<void> {
  if (!autoUpdateEnabled() || !updaterConfigured()) return;
  const check = await checkForUpdate();
  const journal = await updaterStatus();
  const tag = decideAutoUpdate(check, journal);
  if (!tag) return;
  const r = await requestUpdate(tag);
  console.log(`[auto-update] ${r.ok ? `started update to ${tag.slice(0, 10)}` : `could not start: ${r.error}`}`);
}

let started = false;

/** Hourly. The update restarts the app, which starts a new loop. */
export function startAutoUpdateLoop(): void {
  if (started) return;
  started = true;
  const tick = () => void runAutoUpdateTick().catch(() => {});
  setTimeout(tick, FIRST_TICK_MS).unref();
  setInterval(tick, TICK_MS).unref();
}
