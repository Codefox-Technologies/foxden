/**
 * Moving a product's old local files into Library, so nothing is left on
 * the product's own volume and the volume can be retired.
 *
 * Three modes, each safe to run again:
 *
 * - `copy` puts every file under the directory into Library under the same key, then checks Library's hash of it
 *   against the local file's. A key Library already holds with the same bytes counts as done.
 * - `verify` changes nothing: it says which files are in Library whole, which are missing and which differ.
 * - `delete` copies first, then removes each local file **only** once Library has proved, by its own hash, that it
 *   holds exactly those bytes. A file that differs, cannot be read or is not a store key is never deleted: it is
 *   reported, and the run exits non-zero, so "nothing left behind" is something the run says, not something hoped.
 *
 * A torn write the local store left (`<key>.tmp-<hex>`, never named by anything) is reported, and removed by
 * `delete`. Empty directories are removed by `delete` after the files.
 */

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { suiteLink } from "../env/suite.ts";
import { filesLinkPurpose, type LibraryObjectApp } from "./library-apps.ts";
import { createLibraryObjectStore, type LibraryObjectStore } from "./library.ts";
import { isObjectKey } from "./library-wire.ts";
import { ObjectExistsError } from "./index.ts";

export type MoveMode = "copy" | "verify" | "delete";

export interface MoveReport {
  /** Put into Library by this run, and proved whole there. */
  copied: string[];
  /** Already in Library with the same bytes. */
  already: string[];
  /** Not in Library (verify only). */
  missing: string[];
  /** In Library under the key with different bytes: never deleted, needs a person. */
  mismatched: string[];
  /** Could not be read or written; the reason beside it. Never deleted. */
  failed: Array<{ key: string; reason: string }>;
  /** Files whose name is not a store key, so nothing names them through the store. Never deleted. */
  notKeys: string[];
  /** Torn writes (`.tmp-`), removed by `delete`. */
  torn: string[];
  /** Local files removed by `delete`, each after Library proved it holds the same bytes. */
  deleted: string[];
}

const TORN = /\.tmp-[0-9a-f]{12}$/;

async function* walk(root: string, dir = root): AsyncGenerator<string> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw err;
  }
  for (const name of names.sort()) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) continue; // never follow out of the directory
    if (info.isDirectory()) yield* walk(root, path);
    else if (info.isFile()) yield relative(root, path).split(sep).join("/");
  }
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Removes every empty directory under `root` (deepest first), never `root` itself. */
async function pruneEmpty(root: string, dir = root): Promise<boolean> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return false;
  }
  let empty = true;
  for (const name of names) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isDirectory() && !info.isSymbolicLink() && (await pruneEmpty(root, path))) continue;
    empty = false;
  }
  if (empty && dir !== root) {
    await rmdir(dir);
    return true;
  }
  return false;
}

export async function moveLocalObjectsToLibrary(options: {
  dir: string;
  library: LibraryObjectStore;
  mode: MoveMode;
  log?: (line: string) => void;
}): Promise<MoveReport> {
  const { dir, library, mode, log = () => {} } = options;
  const report: MoveReport = { copied: [], already: [], missing: [], mismatched: [], failed: [], notKeys: [], torn: [], deleted: [] };

  for await (const key of walk(dir)) {
    const path = join(dir, ...key.split("/"));
    if (TORN.test(key)) {
      report.torn.push(key);
      if (mode === "delete") await rm(path, { force: true });
      continue;
    }
    if (!isObjectKey(key)) {
      report.notKeys.push(key);
      continue;
    }
    try {
      const local = await sha256File(path);
      let remote = await library.objectHash(key);
      if (remote === null && mode !== "verify") {
        try {
          await library.putObject(key, await readFile(path));
        } catch (err) {
          if (!(err instanceof ObjectExistsError)) throw err; // another run got there first: compare below
        }
        remote = await library.objectHash(key);
        if (remote === local) {
          report.copied.push(key);
          log(`copied ${key}`);
        }
      } else if (remote === local) {
        report.already.push(key);
      }
      if (remote === null) {
        report.missing.push(key);
        continue;
      }
      if (remote !== local) {
        report.mismatched.push(key);
        log(`DIFFERS ${key}: Library holds other bytes under this key; left in place`);
        continue;
      }
      if (mode === "delete") {
        await rm(path);
        report.deleted.push(key);
      }
    } catch (err) {
      const reason = (err as { code?: string }).code ?? (err as Error).message;
      report.failed.push({ key, reason });
      log(`FAILED ${key}: ${reason}; left in place`);
    }
  }
  if (mode === "delete") await pruneEmpty(dir);
  return report;
}

/** What is still only on the local volume after a run: empty means nothing was left behind. */
export function leftBehind(report: MoveReport): string[] {
  return [...report.mismatched, ...report.failed.map((f) => f.key), ...report.notKeys, ...report.missing];
}

/**
 * The one command every moved product runs (its `scripts/move-files-to-library.ts` is a shim over this):
 * `--verify` reads only, `--delete` copies then removes what Library proved it holds, neither flag copies.
 * Exit 0 only when every file is in Library whole (and, with `--delete`, gone from the volume); 1 when anything is
 * left behind; 2 when the product is not linked to Library, so there is nowhere to move to.
 */
export async function runMoveToLibraryCli(options: {
  app: LibraryObjectApp;
  dir: string;
  env: Record<string, string | undefined>;
  argv: readonly string[];
  out?: (line: string) => void;
  fetchImpl?: typeof fetch;
}): Promise<number> {
  const { app, dir, env, argv, out = (l) => console.log(l), fetchImpl } = options;
  const mode: MoveMode = argv.includes("--delete") ? "delete" : argv.includes("--verify") ? "verify" : "copy";
  const link = suiteLink(filesLinkPurpose(app), app, env, "library");
  if (!link?.origin) {
    out(`${app}: not linked to Library (set LIBRARY_ORIGIN and LIBRARY_FILES_SECRET, or run \`foxden link set\`); nothing moved.`);
    return 2;
  }
  const library = createLibraryObjectStore({ app, origin: link.origin, secret: link.secret, fetchImpl });
  out(`${app}: ${mode} ${dir} -> ${link.origin}`);
  const report = await moveLocalObjectsToLibrary({ dir, library, mode, log: out });
  out(
    `${app}: copied ${report.copied.length}, already there ${report.already.length}, deleted ${report.deleted.length}, ` +
      `missing ${report.missing.length}, differ ${report.mismatched.length}, failed ${report.failed.length}, ` +
      `not store keys ${report.notKeys.length}, torn writes ${report.torn.length}${mode === "delete" ? " (removed)" : ""}`,
  );
  const left = leftBehind(report);
  if (left.length) {
    out(`${app}: ${left.length} file(s) are still only on the volume:`);
    for (const key of left.slice(0, 50)) out(`  ${key}`);
    if (left.length > 50) out(`  ... and ${left.length - 50} more`);
    return 1;
  }
  out(mode === "delete" ? `${app}: nothing left behind; the volume holds no files.` : `${app}: every file is in Library.`);
  return 0;
}
