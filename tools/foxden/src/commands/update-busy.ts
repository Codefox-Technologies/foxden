/**
 * The refusal `restart`, `restore` and `backup` share while the box updater
 * is mid-update. With automatic updates on, one can start at any hour; recreating
 * the stack under it kills the sequence that owns the rollback, and a restore or
 * a backup would race its database snapshot.
 */
import { readEnvValues } from "../env/parse.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import type { CommandRunner } from "../ports/runner.ts";
import { stripEscapes } from "../term/untrusted.ts";
import { shortTag, updaterBusy, type UpdaterJournal } from "../updater/client.ts";

/** Every `KEY=value` a container at `installDir` would be started with; empty
 * when the install has no `.env`. The one `.env` read the operate commands
 * share: `backup`, `restore` and the busy check below all take it from here. */
export async function envValuesAt(fs: FsPort, installDir: string): Promise<Map<string, string>> {
  const envPath = `${installDir}/.env`;
  if (!(await fs.exists(envPath))) return new Map();
  return readEnvValues(await fs.readFile(envPath));
}

/** The in-flight journal, or null: also when there is no `.env` to read the
 * updater's secret from. */
export async function updateInFlight(
  runner: CommandRunner,
  fs: FsPort,
  manifest: Manifest,
  installDir: string,
): Promise<UpdaterJournal | null> {
  if (!manifest.updater) return null;
  return updaterBusy(runner, manifest, await envValuesAt(fs, installDir));
}

/** The head every busy refusal shares. The journal's tag is the box's bytes. */
function busyHead(command: string, name: string, journal: UpdaterJournal): string {
  const to = journal.tag ? ` to ${shortTag(stripEscapes(journal.tag))}` : "";
  return `${command}: an update of ${name}${to} is running right now (${journal.state})`;
}

/** `what` finishes "…so foxden <command> would <what>". */
export function busyMessage(command: string, manifest: Manifest, journal: UpdaterJournal, what: string): string {
  return (
    `${busyHead(command, manifest.title, journal)}, so this would ${what}.\n` +
    "  → foxden status   run this again once it shows the update finished"
  );
}

/** The same refusal for a step of `foxden update` that would recreate the
 * updater mid-update: the one moment its rollback matters. `why` finishes the
 * sentence, `retry` is the command to run once it has finished. `name` is the
 * product whose update is running: one updater serves every product, so it may
 * not be the one being updated. */
export function busyAppRefusal(name: string, journal: UpdaterJournal, why: string, retry: string): string {
  return (
    `${busyHead("foxden update", name, journal)}, ${why}\n` +
    `  → ${retry}   again once \`foxden status\` shows it finished`
  );
}

export function busyRestartRefusal(manifest: Manifest, journal: UpdaterJournal, why: string, retry: string): string {
  return busyAppRefusal(manifest.title, journal, why, retry);
}
