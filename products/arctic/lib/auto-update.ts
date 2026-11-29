import "server-only";
import { getAppSecretSync, setAppSecret } from "./db";
import { checkForUpdate, type UpdateCheck } from "./updates";
import { requestUpdate, updaterConfigured, updaterStatus, type UpdaterJournal } from "./updater-client";

/**
 * Automatic updates for a self-hosted install: the same sidecar sequence the
 * "Update now" button drives, started by the app itself when a newer build is
 * published and an admin has opted in.
 *
 * Off by default. Nothing changes on the box unless an
 * operator asks, and a restart mid-call drops the notetaker out of that call —
 * so the switch is an explicit admin decision stored in `app_secrets`, and
 * `ARCTIC_AUTO_UPDATE=1` in .env only seeds it for a box set up from the CLI.
 */

const KEY = "ARCTIC_AUTO_UPDATE";
const FIRST_TICK_MS = 5 * 60_000;
const TICK_MS = 60 * 60_000;

export function autoUpdateEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const stored = getAppSecretSync(KEY);
  if (stored !== null) return stored === "1";
  return env.ARCTIC_AUTO_UPDATE?.trim() === "1";
}

/** Stores an explicit "0" rather than deleting, so turning it off beats a .env that says 1. */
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

// An outcome that means "this tag did not take". Retrying it every hour would
// restart the app into the same failure every hour; the next published build
// (a different tag) is what gets tried next, or an admin presses the button.
const GAVE_UP: UpdaterJournal["state"][] = ["rolled-back", "rollback-failed", "interrupted", "failed"];

/** The tag to update to, or null. Pure, so the rules are testable without a sidecar. */
export function decideAutoUpdate(check: UpdateCheck, journal: UpdaterJournal | null): string | null {
  if (check.state !== "available") return null;
  if (journal && BUSY.includes(journal.state)) return null;
  if (journal?.tag === check.latest && GAVE_UP.includes(journal.state)) return null;
  return check.latest;
}

export async function runAutoUpdateTick(): Promise<void> {
  if (!autoUpdateEnabled() || !updaterConfigured()) return;
  const check = await checkForUpdate();
  const journal = await updaterStatus();
  const tag = decideAutoUpdate(check, journal);
  if (!tag) return;
  const r = await requestUpdate(tag);
  console.log(`[auto-update] ${r.ok ? `started update to ${tag.slice(0, 10)}` : `could not start: ${r.error}`}`);
}

let started = false;

/** Hourly, from the server process. The app is restarted by the update itself, which starts a fresh loop. */
export function startAutoUpdateLoop(): void {
  if (started) return;
  started = true;
  const tick = () => void runAutoUpdateTick().catch(() => {});
  setTimeout(tick, FIRST_TICK_MS).unref();
  setInterval(tick, TICK_MS).unref();
}
