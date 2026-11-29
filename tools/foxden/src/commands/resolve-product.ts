/**
 * Which product is this command about? One rule everywhere: 1. `--product`;
 * 2. `FOXDEN_PRODUCT`; 3. exactly one catalog product with an
 * `<installDir>/.env` (the box's recorded install dir, the manifest dir, or a
 * `legacyInstallDirs` entry: in that order);
 * 4. several → ask on a terminal (the launcher passes no flags, so refusing
 * there is a dead end), else refuse with the list; 5. none → "recall", not an
 * error (doctor and init must work on a bare box). Returns a result, never
 * throws: the caller renders it in its own output mode and exits 2.
 */
import { canonicalProductId, catalog, displayWord, productWords, productWordsHint } from "../catalog.ts";
import type { Env } from "../term/capabilities.ts";
import { loadManifest, MANIFEST_IDS, NOT_INSTALLABLE } from "../manifest/load.ts";
import { didYouMean } from "../term/usage.ts";
import { cancelled, clackAsk, type Ask } from "../term/ask.ts";
import type { AppId } from "@codefox/shared/contracts/events.ts";
import { deepFreeze } from "../manifest/freeze.ts";
import type { Manifest } from "../manifest/schema.ts";
import type { FsPort } from "../ports/fs.ts";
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

/** Where one product is installed: the first of the box's recorded dir (what
 * `foxden init --install-dir` landed on: install-record.ts), `installDir` and
 * `legacyInstallDirs` holding a `.env`, or null. Probed together: over SSH
 * each `exists` is a round-trip, and the launcher asks about them all. The
 * record is only a hint: a row whose `.env` is gone falls through, so an
 * uninstall never leaves a phantom. An explicit `--install-dir` never reaches
 * here: each command applies it first. */
export async function locateInstall(id: string, fs: FsPort, record?: InstallRecord): Promise<string | null> {
  const manifest = loadManifest(id);
  const recorded = (record ?? (await readInstallRecord(fs)))[id];
  const dirs = [...(recorded === undefined ? [] : [recorded]), manifest.installDir, ...manifest.legacyInstallDirs].filter(
    (dir, i, all) => all.indexOf(dir) === i,
  );
  const present = await Promise.all(dirs.map((dir) => fs.exists(`${dir}/.env`)));
  const hit = present.indexOf(true);
  return hit === -1 ? null : dirs[hit]!;
}

/** Every catalog product installed on `fs`, in manifest order. */
export async function installedProducts(fs: FsPort, record?: InstallRecord): Promise<string[]> {
  // Read once for the whole sweep, not once per product: over SSH that is six
  // round-trips for one file.
  const known = record ?? (await readInstallRecord(fs));
  const located = await Promise.all(MANIFEST_IDS.map((id) => locateInstall(id, fs, known)));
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

/** The compiled manifest re-rooted at the directory the stack was actually
 * found in: the recorded dir, or the legacy directory a hand-deployed Arctic
 * lives in: so no command has to learn either. */
export async function manifestOnBox(id: string, fs: FsPort, record?: InstallRecord): Promise<Manifest> {
  const manifest = loadManifest(id);
  const dir = await locateInstall(id, fs, record);
  return dir === null ? manifest : manifestAt(manifest, dir);
}

/** The one explanation for an unresolvable product word, shared by the three
 * resolvers. Every suite product has a compiled manifest (resolve-product.test.ts
 * pins it), so a word that did not resolve names nothing in the suite. Call
 * only for a word that did NOT resolve. */
export function explainUnknownProduct(word: string, commandPrefix: string): string {
  const near = didYouMean(word.trim().toLowerCase(), productWords());
  return `${commandPrefix}: unknown product "${word}".` + (near ? ` Did you mean \`${near}\`?` : "");
}

/** The one refusal for an unoperable product word: the shared explanation plus
 * what this build can do. Both resolvers print exactly this, so it cannot drift. */
export function unknownProductRefusal(word: string): string {
  return `${explainUnknownProduct(word, "foxden")}\n  → this build can operate: ${productWordsHint()}.`;
}

/** The "not installed here" refusal, in one wording for every command that
 * needs an install to operate (`status`, `logs`, `restart`, `config`): the
 * product, the file that is missing, and a `→` affordance (audit 12 §H1,
 * rewrite #1). Four hand-written copies said it four ways: "at <dir>",
 * "(no .env)", one with no arrow at all. `alsoList` adds `foxden list` for
 * `status`, where a stranger lands first; the two arrow lines pad their second
 * column from the command length, as the copy standard requires. */
export function notInstalledRefusal(
  command: string,
  manifest: Manifest,
  installDir: string,
  alsoList = false,
): string {
  const init = `foxden init --products ${displayWord(manifest.id)}`;
  const first = `foxden ${command}: ${manifest.name} is not installed on this box; there is no ${installDir}/.env.`;
  // operateOnly: init refuses it, so never offer it as the way out.
  if (NOT_INSTALLABLE.includes(manifest.id)) return alsoList ? `${first}\n  → foxden list   see the other products` : first;
  if (!alsoList) return `${first}\n  → ${init}   install it`;
  const width = Math.max(init.length, "foxden list".length);
  return (
    `${first}\n` +
    `  → ${init.padEnd(width)}   install it\n` +
    `  → ${"foxden list".padEnd(width)}   see the other products`
  );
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
): Promise<ResolveProductResult> {
  // One read of the box's install record for the whole resolution.
  const record = await readInstallRecord(fs);
  const explicit = productFlag(args) ?? (env.FOXDEN_PRODUCT || undefined);
  if (explicit !== undefined) {
    // Same words `list`/`--products` take: `--product arctic` was once refused.
    const id = operableProductId(explicit);
    // The same string productOrRefuse prints: one refusal, either check.
    if (id === null) return { ok: false, error: unknownProductRefusal(explicit) };
    return { ok: true, manifest: await manifestOnBox(id, fs, record), defaulted: false };
  }

  const installed = await installedProducts(fs, record);

  if (installed.length > 1) {
    if (ask) {
      const picked = await ask.select({
        message: "Which product?",
        options: installed.map((id) => ({ value: id, label: productLabel(id), hint: displayWord(id) })),
      });
      if (cancelled(picked)) return { ok: false, error: "cancelled", cancelled: true };
      return { ok: true, manifest: await manifestOnBox(picked, fs, record), defaulted: false };
    }
    return {
      ok: false,
      error:
        `foxden: several products are installed on this box (${installed.map(word).join(", ")}); ` +
        "pass --product <id> (or set FOXDEN_PRODUCT) to say which one.",
    };
  }

  const only = installed[0];
  return only !== undefined
    ? { ok: true, manifest: await manifestOnBox(only, fs, record), defaulted: false }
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
): Promise<{ ok: true; manifests: Manifest[]; defaulted: boolean } | { ok: false; error: string }> {
  const record = await readInstallRecord(fs);
  const explicit = productFlag(args) ?? (env.FOXDEN_PRODUCT || undefined);
  if (explicit !== undefined) {
    const id = canonicalProductId(explicit);
    if (id === null || !MANIFEST_IDS.includes(id)) return { ok: false, error: unknownProductRefusal(explicit) };
    return { ok: true, manifests: [await manifestOnBox(id, fs, record)], defaulted: false };
  }
  const installed = await installedProducts(fs, record);
  if (installed.length === 0) return { ok: true, manifests: [loadManifest(DEFAULT_PRODUCT_ID)], defaulted: true };
  return { ok: true, manifests: await Promise.all(installed.map((id) => manifestOnBox(id, fs, record))), defaulted: false };
}

/** One product as typed, with the manifest id where they differ: an error
 * saying only "management" names something the operator has never seen. */
function word(id: string): string {
  const shown = displayWord(id);
  return shown === id ? id : `${shown} (${id})`;
}

/** The picker's row: brand name and descriptor, as `foxden list` prints them. */
function productLabel(id: string): string {
  const entry = catalog().find((e) => e.id === id);
  if (!entry) return id;
  return entry.descriptor ? `${entry.name}  ${entry.descriptor}` : entry.name;
}
