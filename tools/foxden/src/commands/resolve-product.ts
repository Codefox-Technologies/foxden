/**
 * Which product is this command about? One rule everywhere: 1. `--product`;
 * 2. `FOXDEN_PRODUCT`; 3. exactly one catalog product with an
 * `<installDir>/.env` (the box's recorded install dir, the manifest dir, or a
 * `legacyInstallDirs` entry: in that order);
 * 4. several → ask on a terminal, else refuse with the list; 5. none → "recall", not an
 * error (doctor and init must work on a bare box). Returns a result, never
 * throws: the caller renders it in its own output mode and exits 2.
 */
import { noSuchApp } from "../app-words.ts";
import { canonicalProductId, displayWord, fullName, plainName } from "../catalog.ts";
import type { Env } from "../term/capabilities.ts";
import { loadManifest, MANIFEST_IDS, NOT_INSTALLABLE } from "../manifest/load.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { deepFreeze } from "../manifest/freeze.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
import { QUICK_TIMEOUT_MS, type CommandRunner } from "../ports/runner.ts";
import { readInstallRecord, type InstallRecord } from "../install-record.ts";

/** The auto-detect fallback when no product is named and none is installed. */
export const DEFAULT_PRODUCT_ID: AppId = "recall";

export type ResolveProductResult =
  /** `defaulted` is rule 5: a guess, which product-specific advice must say:
   * doctor handed Arctic's sizing floor to someone who never named it. */
  | { ok: true; manifest: Manifest; defaulted: boolean }
  /** `cancelled` is ^C at the picker: the caller exits 130, not 2. */
  | { ok: false; error: string; cancelled?: boolean };

/** The `ask` to hand `resolveProduct`: clack on a terminal, nothing otherwise,
 * so `--json`, a pipe and CI keep their flag refusal. */
export function askIf(interactive: boolean, ask?: Ask): Ask | undefined {
  return interactive ? (ask ?? clackAsk) : undefined;
}

/** Pulls `--product <id>` out of an argv slice: one spelling, not six. */
export function productFlag(args: readonly string[]): string | undefined {
  // Last one wins, as splitProduct validates: checked product == used product.
  let found: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--product") found = args[i + 1];
    // `--products=a,b` works, so `--product=x` must too.
    else if (arg?.startsWith("--product=")) found = arg.slice("--product=".length);
  }
  return found;
}

/** Running compose projects on a box: project name to the directory its compose
 * file lives in (`com.docker.compose.project.working_dir`). */
export type RunningProjects = ReadonlyMap<string, string>;

/** The running stacks' own account of where they live, for an install put at a
 * directory no manifest lists (say `/srv/meet`). Read off the containers' compose
 * labels, so it needs Docker and nothing else. Never throws: no Docker, a stopped
 * daemon or a dropped link is an empty answer, and the `.env` probes still stand. */
export async function runningComposeProjects(runner: CommandRunner): Promise<RunningProjects> {
  const out = new Map<string, string>();
  try {
    const res = await runner.run(
      ["docker", "ps", "--format", '{{.Label "com.docker.compose.project"}}\t{{.Label "com.docker.compose.project.working_dir"}}'],
      { timeoutMs: QUICK_TIMEOUT_MS },
    );
    if (res.code !== 0) return out;
    for (const line of res.stdout.split("\n")) {
      const [project, dir] = line.split("\t").map((t) => t.trim());
      // Absolute only, as the install record: a relative dir names nothing.
      if (project && dir?.startsWith("/") && !out.has(project)) out.set(project, dir.replace(/\/+$/, "") || "/");
    }
  } catch {
    // Unreachable box or no docker: nothing running that we can name.
  }
  return out;
}

/** Where one product is installed: the first of the box's recorded dir (what
 * `foxden install --install-dir` landed on: install-record.ts), the working dir of
 * its running compose project (`running`, when the caller read it), `installDir`
 * and `legacyInstallDirs` holding a `.env`, or null. Probed together: over SSH
 * each `exists` is a round-trip, and the first screen asks about them all. The
 * record and the running project are only hints: a row whose `.env` is gone
 * falls through, so an uninstall never leaves a phantom. An explicit
 * `--install-dir` never reaches here: each command applies it first. */
export async function locateInstall(
  id: string,
  fs: FsPort,
  record?: InstallRecord,
  running?: RunningProjects,
): Promise<string | null> {
  const manifest = loadManifest(id);
  const recorded = (record ?? (await readInstallRecord(fs)))[id];
  const live = running?.get(manifest.stack.name);
  const dirs = [
    ...(recorded === undefined ? [] : [recorded]),
    ...(live === undefined ? [] : [live]),
    manifest.installDir,
    ...manifest.legacyInstallDirs,
  ].filter((dir, i, all) => all.indexOf(dir) === i);
  const present = await Promise.all(dirs.map((dir) => fs.exists(`${dir}/.env`)));
  const hit = present.indexOf(true);
  return hit === -1 ? null : dirs[hit]!;
}

/** Every catalog product installed on `fs`, in manifest order. */
export async function installedProducts(fs: FsPort, record?: InstallRecord, running?: RunningProjects): Promise<string[]> {
  // Read once for the whole sweep, not once per product: over SSH that is six
  // round-trips for one file.
  const known = record ?? (await readInstallRecord(fs));
  const located = await Promise.all(MANIFEST_IDS.map((id) => locateInstall(id, fs, known, running)));
  return MANIFEST_IDS.filter((_, i) => located[i] !== null);
}

/** The manifest re-rooted at the dir THIS run operates on: `--install-dir` when
 * the operator named one, else the box's own. Every `<installDir>/…` path the
 * manifest states (backups, the bot last-auth marker) then names the real
 * directory rather than the compiled default. Eight commands did this by hand,
 * each carrying its own copy of that paragraph. */
export function rootedAt(manifest: Manifest, installDirFlag?: string): Manifest {
  return manifestAt(manifest, installDirFlag ?? manifest.installDir);
}

/**
 * The compiled manifest re-rooted at `installDir`. Everything the manifest
 * states as `<installDir>/…` moves with it: including the paths it happens to
 * spell out absolutely, like recall's bot `last-auth` marker, which is a
 * RELATIVE bind mount (`./data/bot-service`) in the compose file and therefore
 * follows the compose project directory. What must NOT move is the compose
 * project NAME: manifests pin `stack.name` CONSTANT precisely so a stack staged
 * elsewhere still finds its named volumes (`codefox-recall_recall-data`).
 * Frozen; the compiled manifest is untouched.
 */
export function manifestAt(manifest: Manifest, installDir: string): Manifest {
  if (installDir === manifest.installDir) return manifest;
  const reroot = (p: string): string | null =>
    p === manifest.installDir || p.startsWith(`${manifest.installDir}/`) ? installDir + p.slice(manifest.installDir.length) : null;
  const botPath = manifest.botIdentity ? reroot(manifest.botIdentity.sessionAgeCheckPath) : null;
  return deepFreeze({
    ...manifest,
    installDir,
    ...(manifest.botIdentity && botPath !== null
      ? { botIdentity: { ...manifest.botIdentity, sessionAgeCheckPath: botPath } }
      : {}),
  });
}

/** Where each of `ids` is, for a command that operates it: the known directories first, then, only for those none
 * holds and with the box's `runner` to ask, the running compose project's own directory (an install put by hand at,
 * say, `/srv/meet`). A box laid out where foxden expects is never asked. */
export async function locateAll(
  ids: readonly string[],
  fs: FsPort,
  record: InstallRecord,
  runner?: CommandRunner,
): Promise<Array<string | null>> {
  const found = await Promise.all(ids.map((id) => locateInstall(id, fs, record)));
  if (runner === undefined || !found.includes(null)) return found;
  const running = await runningComposeProjects(runner);
  if (running.size === 0) return found;
  return Promise.all(ids.map(async (id, i) => found[i] ?? locateInstall(id, fs, record, running)));
}

/** `id`'s manifest rooted at where `locateAll` found it, else as compiled. */
function foundAt(id: string, dir: string | null | undefined): Manifest {
  const manifest = loadManifest(id);
  return dir ? manifestAt(manifest, dir) : manifest;
}

/** The one refusal for a word that names no app here. */
export function unknownProductRefusal(word: string): string {
  return `foxden: ${noSuchApp(word)}`;
}

/** The "not installed here" refusal, in one wording for every command that works on an install. */
export function notInstalledRefusal(command: string, manifest: Manifest, installDir: string, nothing = false): string {
  // No app was named and none is here: the one it would have fallen back to is not what is missing.
  if (nothing) return `foxden ${command}: nothing is installed on this server yet.\n  → foxden install`;
  const first = `foxden ${command}: ${plainName(manifest.id)} is not installed on this server (there is no ${installDir}/.env).`;
  // operateOnly: install refuses it, so never offer it as the way out.
  return NOT_INSTALLABLE.includes(manifest.id) ? first : `${first}\n  → foxden install ${displayWord(manifest.id)}`;
}

/** The manifest id a product word names: id, brand alias or display name, the
 * same words `list`/`--products` take: or null when this build cannot operate
 * it. The one test both `productOrRefuse` and `resolveProduct` apply. */
export function operableProductId(word: string): string | null {
  const id = canonicalProductId(word);
  return id !== null && MANIFEST_IDS.includes(id) ? id : null;
}

export async function resolveProduct(
  args: readonly string[],
  fs: FsPort,
  /** The run's environment (plan §10b); `FOXDEN_PRODUCT` is read only here. */
  env: Env,
  /** The prompt seam, passed ONLY with a terminal to ask on; absent means never
   * prompt, so a script, `--json` or CI gets the flag refusal below. */
  ask?: Ask,
  /** The box's runner: finds an install put by hand in a directory no manifest lists (`runningComposeProjects`). */
  runner?: CommandRunner,
): Promise<ResolveProductResult> {
  // One read of the box's install record for the whole resolution.
  const record = await readInstallRecord(fs);
  const explicit = productFlag(args) ?? (env.FOXDEN_PRODUCT || undefined);
  if (explicit !== undefined) {
    // Same words `list`/`--products` take: `--product arctic` was once refused.
    const id = operableProductId(explicit);
    // The same string productOrRefuse prints: one refusal, either check.
    if (id === null) return { ok: false, error: unknownProductRefusal(explicit) };
    return { ok: true, manifest: foundAt(id, (await locateAll([id], fs, record, runner))[0]), defaulted: false };
  }

  const dirs = await locateAll(MANIFEST_IDS, fs, record, runner);
  const installed = MANIFEST_IDS.filter((_, i) => dirs[i] !== null);
  const onBox = (id: string): Manifest => foundAt(id, dirs[MANIFEST_IDS.indexOf(id)]);

  if (installed.length > 1) {
    if (ask) {
      const picked = await ask.select({
        message: "Which app?",
        options: installed.map((id) => ({ value: id, label: fullName(id) })),
      });
      if (cancelled(picked)) return { ok: false, error: "cancelled", cancelled: true };
      return { ok: true, manifest: onBox(picked), defaulted: false };
    }
    return {
      ok: false,
      error:
        `foxden: which app? This server has ${installed.map(displayWord).join(", ")}.\n` +
        `  → name it after the command (${displayWord(installed[0]!)}), or set FOXDEN_PRODUCT`,
    };
  }

  const only = installed[0];
  return only !== undefined
    ? { ok: true, manifest: onBox(only), defaulted: false }
    : { ok: true, manifest: loadManifest(DEFAULT_PRODUCT_ID), defaulted: true };
}

/**
 * Every product a whole-box command examines, in manifest order: the one named
 * by `--product`/`FOXDEN_PRODUCT` (refused as `resolveProduct` refuses it),
 * else every installed product, else the rule-5 default. Never asks: a
 * command that reads the box reads all of it, the way `brew doctor` or
 * `gitlab:check` do; naming one product is a narrowing, not a prompt.
 */
export async function resolveProducts(
  args: readonly string[],
  fs: FsPort,
  env: Env,
  runner?: CommandRunner,
): Promise<{ ok: true; manifests: Manifest[]; defaulted: boolean } | { ok: false; error: string }> {
  const record = await readInstallRecord(fs);
  const explicit = productFlag(args) ?? (env.FOXDEN_PRODUCT || undefined);
  if (explicit !== undefined) {
    const id = canonicalProductId(explicit);
    if (id === null || !MANIFEST_IDS.includes(id)) return { ok: false, error: unknownProductRefusal(explicit) };
    return { ok: true, manifests: [foundAt(id, (await locateAll([id], fs, record, runner))[0])], defaulted: false };
  }
  const dirs = await locateAll(MANIFEST_IDS, fs, record, runner);
  const installed = MANIFEST_IDS.flatMap((id, i) => (dirs[i] ? [foundAt(id, dirs[i])] : []));
  if (installed.length === 0) return { ok: true, manifests: [loadManifest(DEFAULT_PRODUCT_ID)], defaulted: true };
  return { ok: true, manifests: installed, defaulted: false };
}
