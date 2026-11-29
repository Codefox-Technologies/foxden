/**
 * The compose invocation every operate command shares. A stack need not have
 * been installed by foxden to be operated by it: hand-deployed boxes have the
 * product's own compose file and none of foxden's overlays, which `status`
 * once read as "not installed" (and would have passed `-f` a missing file).
 * So the stack is read from the files present, absent overlays are named once,
 * and only the product's own file decides whether anything is installed.
 */
import { readEnvValues } from "../env/parse.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";

/** The saved stack cannot safely be operated until its files are repaired. */
export class ComposeTopologyError extends Error {}

/**
 * `--project-directory <installDir>` is what carries the version pin: Compose
 * loads `<project-directory>/.env` for `${…}` interpolation, so `init`'s
 * `TAG` resolves `image: repo:${TAG:-latest}` under restart/status/logs alike.
 * Deliberately not copied into the process env: a process-env `TAG` would
 * OUTRANK the file's, and the file is the record of what the box runs.
 */
export function composeBaseArgv(installDir: string, composeFiles: readonly string[]): string[] {
  const argv = ["docker", "compose", "--project-directory", installDir];
  for (const file of composeFiles) argv.push("-f", `${installDir}/${file}`);
  return argv;
}

/** Profiles belong to the installed topology, not the release defaults.
 * An absent or empty record enables no optional services. Always pass it,
 * including the empty string, so the caller's shell cannot enable TLS or a
 * larger bot fleet. TAG and COMPOSE_FILE remain the installation's values. */
export function composeEnv(values: ReadonlyMap<string, string>): Record<string, string> {
  return { COMPOSE_PROFILES: values.get("COMPOSE_PROFILES") ?? "" };
}

/** Read on the target box. An unreadable configuration must stop a mutation,
 * never fall back to profiles that could claim another proxy's ports. */
export async function readComposeEnv(fs: FsPort, installDir: string): Promise<Record<string, string>> {
  return composeEnv(readEnvValues(await fs.readFile(`${installDir}/.env`)));
}

/** The file a bare `docker compose` reads beside the project's own, for the operator's changes. */
export const OPERATOR_OVERRIDE = "compose.override.yaml";

export interface ComposeFiles {
  /** The manifest's files that exist under the install dir, in manifest order. */
  present: string[];
  missing: string[];
  /** The product's own compose file (the manifest's first) is on the box. */
  installed: boolean;
}

export async function presentComposeFiles(fs: FsPort, installDir: string, manifest: Manifest): Promise<ComposeFiles> {
  const present: string[] = [];
  const missing: string[] = [];
  for (const file of manifest.stack.composeFiles) {
    (await fs.exists(`${installDir}/${file}`) ? present : missing).push(file);
  }
  // The sizing overlay init selected is recorded in the box's own .env as
  // COMPOSE_FILE (init writes the overlay file whether or not it was
  // selected, so presence alone says nothing). An explicit `-f` list
  // overrides that variable, which is how `foxden restart` on a baseline box
  // brought the whole four-bot fleet up on 3.7 GB: the overlay's `profiles:
  // ["fleet"]` rows were never read. So the record is honoured here, once,
  // for every command that builds a compose argv.
  for (const file of await recordedOverlays(fs, installDir, manifest)) {
    if (!(await fs.exists(`${installDir}/${file}`))) {
      throw new ComposeTopologyError(`The installed capacity file ${installDir}/${file} is missing.\n  → restore it from the matching Foxden release before operating this stack; omitting it can start a larger fleet.`);
    }
    if (!present.includes(file)) present.push(file);
  }
  // The operator's own override, read last, as a bare `docker compose` reads it: the explicit -f list would
  // otherwise drop it on every restart and update. On an internal-TLS box it is what makes the apps trust the
  // private certificate authority; the updater reads it too.
  if (await fs.exists(`${installDir}/${OPERATOR_OVERRIDE}`)) present.push(OPERATOR_OVERRIDE);
  const primary = manifest.stack.composeFiles[0];
  return { present, missing, installed: primary !== undefined && present.includes(primary) };
}

/** The manifest overlays named by COMPOSE_FILE in `<installDir>/.env`, in
 * the file's order; empty when there is no .env, no such key, or nothing
 * in it is an overlay this manifest knows. */
async function recordedOverlays(fs: FsPort, installDir: string, manifest: Manifest): Promise<string[]> {
  const overlayFiles = new Set(manifest.stack.overlays.map((o) => o.file));
  if (overlayFiles.size === 0) return [];
  const envPath = `${installDir}/.env`;
  if (!(await fs.exists(envPath))) return [];
  // An unreadable record is not an absent record. Propagate the error rather
  // than guessing the default fleet size during a restart or update.
  const text = await fs.readFile(envPath);
  const recorded = readEnvValues(text).get("COMPOSE_FILE");
  if (recorded === undefined) return [];
  return recorded.split(":").map((f) => f.trim()).filter((f) => overlayFiles.has(f));
}

/** One line naming the overlays a hand-deployed install lacks, or null when
 * the install is complete (or not an install at all). */
export function handDeployedNote(manifest: Manifest, files: ComposeFiles): string | null {
  if (!files.installed || files.missing.length === 0) return null;
  const verb = files.missing.length === 1 ? "is" : "are";
  return (
    `${manifest.name} here was deployed by hand: ${files.missing.join(", ")} ${verb} not on the box, ` +
    `so foxden reads the stack from ${files.present.join(", ")}`
  );
}
