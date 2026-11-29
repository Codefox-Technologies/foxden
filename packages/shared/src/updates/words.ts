/**
 * The words for an update, said once for the console and the suite CLI: what each state of the updater's journal is
 * called, the one sentence that says what an update does, and the name of the "updates itself" switch.
 *
 * Both surfaces take these and add nothing, so the Products table, Settings > Updates and `foxden update` cannot
 * phrase the same promise three ways. The raw state token (`rolled-back`) stays in JSON; a person reads the label.
 */
import type { UpdaterState } from "./updater-client.ts";

/** What a state is called, and the chip a finished run wears (null where the state is a step, not an ending). */
export const JOURNAL_WORDS: Record<UpdaterState, { label: string; chip: string | null }> = {
  idle: { label: "Nothing running", chip: null },
  starting: { label: "Starting", chip: null },
  pulling: { label: "Pulling the new images", chip: null },
  snapshotting: { label: "Snapshotting the database", chip: null },
  applying: { label: "Restarting the app", chip: null },
  verifying: { label: "Waiting for it to report healthy", chip: null },
  "rolling-back": { label: "Putting the previous version back", chip: null },
  "restoring-db": { label: "Putting the pre-update database back", chip: null },
  succeeded: { label: "Updated", chip: "Updated" },
  "rolled-back": { label: "Rolled back", chip: "Rolled back" },
  "rollback-failed": { label: "Rollback failed", chip: "Needs an operator" },
  interrupted: { label: "Update interrupted", chip: "Interrupted" },
  failed: { label: "Update failed", chip: "Failed" },
};

/** What an update does, as one sentence. */
export const UPDATE_PROMISE =
  "Pulls the new images, snapshots the database, restarts the app, waits for it to report healthy, and puts the previous version back if it does not come up.";

/** The "updates itself" switch: the column, what turning it on and off says. */
export const AUTO_UPDATE_WORDS = {
  state: "Updates itself",
  on: "installs new versions by itself",
  off: "no longer updates itself",
} as const;
