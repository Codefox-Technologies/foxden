/**
 * The `seed_kv` engine over `FsPort`: install.sh:262-283's exact semantics
 * (research notes §1 step 8), sed-free: replace the line if the key exists
 * (even blank), else append `KEY=VALUE`. `ifBlank` narrows that to "only when
 * empty or missing": the `ARCTIC_UPDATER_SECRET`/`_URL` backfill on a re-run,
 * which must never clobber a secret an earlier install generated.
 * Every write goes through `FsPort#writeFileAtomic` at `0o600`: install.sh's
 * `sed -i` tmp+rename plus its explicit `chmod 600`. Never logs a value.
 */

import type { FsPort } from "../ports/fs.ts";
import { type EnvLine, isBlankValue, kvLine, parseEnv, serializeEnv } from "./parse.ts";

/** `# KEY=`: a key foxden (or an operator) commented out, with no value (a
 * trailing note is allowed: `commentOutBlankOptional` keeps the example's).
 * The character class is `parseEnv`'s on purpose: the two must agree about
 * what a key is, or a commented key would be invisible to the writer that
 * commented it. A commented line WITH a value is documentation
 * (`# APP_URL=https://…` in an example), not this key's line to revive. */
const COMMENTED_KV = /^#\s?([A-Z_][A-Z0-9_]*)=\s*(#.*)?$/;

/** The key a commented-out `.env` line names, or null. */
export function commentedKeyOf(raw: string): string | null {
  return COMMENTED_KV.exec(raw)?.[1] ?? null;
}

export interface SeedOp {
  key: string;
  value: string;
  /** Only set this key when its current value is empty/missing: never
   * overwrite an existing non-blank value. */
  ifBlank?: boolean;
}

const ENV_MODE = 0o600;

/** Pure line-list transform: install.sh's `seed_kv` loop, one op at a time.
 * Exported so seedEnv/freshEnvFromExample share it and tests assert on lines
 * without a filesystem. */
export function applySeedOps(lines: readonly EnvLine[], ops: readonly SeedOp[]): EnvLine[] {
  const result = [...lines];
  for (const op of ops) {
    // The LAST line is what Compose hands the container, so it is the one
    // replaced: replacing the first left the box on the old value while this
    // said "replaced".
    let idx = -1;
    for (let i = 0; i < result.length; i++) {
      const l = result[i]!;
      if (l.kind === "kv" && l.key === op.key) idx = i;
    }
    if (idx === -1) {
      // A key this writer commented out (`commentOutBlankOptional`) is still
      // this key's line: setting it again revives THAT line rather than
      // appending a second one below the `# KEY=` the operator is reading.
      const commented = result.findIndex((l) => l.kind === "other" && commentedKeyOf(l.raw) === op.key);
      if (commented !== -1) {
        result[commented] = kvLine(op.key, op.value);
        continue;
      }
      // Key absent entirely counts as "blank" for ifBlank purposes too.
      // A file that ends in a newline parses to a final empty line; the new key
      // goes BEFORE it, so the file still ends in one. Pushed after it, the
      // write ended `…\n\nKEY=v` with no newline, and the next `>>`: the
      // updater sidecar pinning TAG: glued itself onto KEY's value: Corsac's
      // UPDATER_SECRET became `<hex>TAG=<sha>` on its first update.
      const last = result[result.length - 1];
      const at = last !== undefined && last.kind === "other" && last.raw === "" ? result.length - 1 : result.length;
      result.splice(at, 0, kvLine(op.key, op.value));
      continue;
    }
    const existing = result[idx]!;
    if (existing.kind === "kv" && op.ifBlank && !isBlankValue(existing.value)) {
      continue; // preserve the existing non-blank value
    }
    result[idx] = kvLine(op.key, op.value);
    // Earlier duplicates become `# KEY=`, value dropped, as `unset` spells it:
    // one line per key is the only file every reader agrees about.
    for (let i = 0; i < idx; i++) {
      const line = result[i]!;
      if (line.kind === "kv" && line.key === op.key) result[i] = { kind: "other", raw: `# ${op.key}=` };
    }
  }
  return result;
}

/**
 * An OPTIONAL key with no value is commented out instead of written blank.
 * Compose passes `KEY=` through as the empty string, which is NOT the same as
 * unset: Arctic's `acme_ca {$ARCTIC_ACME_CA:https://…}` took "" as the ACME
 * directory URL and Caddy refused to start: on a box whose `.env` said only
 * what the shipped example says. Commented, the container sees the key unset
 * and the product's own default applies, and `applySeedOps` revives the same
 * line the moment anything sets the key.
 * `optionalKeys` is the manifest's judgement (`optionalEnvKeys`, manifest/keys.ts);
 * a required key stays exactly as it was written, blank or not.
 */
export function commentOutBlankOptional(
  lines: readonly EnvLine[],
  optionalKeys: ReadonlySet<string>,
): EnvLine[] {
  return lines.map((line) => {
    if (line.kind !== "kv" || !optionalKeys.has(line.key)) return line;
    if (!isBlankValue(line.value)) return line;
    // The WHOLE line is commented, so the example's own explanatory trailer
    // (`BACKUP_RCLONE_REMOTE=   # e.g. s3recall:…`) is still there to read.
    return { kind: "other", raw: `# ${line.raw}` };
  });
}

/**
 * The inverse of a seed op: the key's line becomes `# KEY=`, which is how this
 * writer spells "unset" everywhere (`commentOutBlankOptional`, and the `#KEY=`
 * lines the examples ship). NOT `KEY=`: Compose passes an empty string through
 * as a set-but-empty value, which is what took Caddy's ACME directory URL to ""
 * and stopped the container from starting.
 * The old VALUE is dropped rather than parked in the comment: a secret left
 * behind a `#` is still a secret in the file, and there is no reader that would
 * ever want it back.
 * A key that is already commented, or absent, is left exactly as it is: unset
 * is a state, so asking for it twice is a no-op (PRD §4.3).
 */
export function applyUnsetOps(lines: readonly EnvLine[], keys: readonly string[]): EnvLine[] {
  const wanted = new Set(keys);
  return lines.map((line) => (line.kind === "kv" && wanted.has(line.key) ? { kind: "other", raw: `# ${line.key}=` } : line));
}

/** Reads `path`, applies `ops` with `seed_kv` semantics, and writes the
 * result back atomically at `0o600`. */
export async function seedEnv(fs: FsPort, path: string, ops: readonly SeedOp[]): Promise<void> {
  const text = await fs.readFile(path);
  const lines = applySeedOps(parseEnv(text), ops);
  await fs.writeFileAtomic(path, serializeEnv(lines), ENV_MODE);
}

/** `seedEnv` for a write that both sets and unsets: one read, one atomic
 * write, so a mixed change (an `import` or an `edit`) cannot half-apply. */
export async function writeEnv(
  fs: FsPort,
  path: string,
  ops: readonly SeedOp[],
  unsetKeys: readonly string[] = [],
): Promise<void> {
  const text = await fs.readFile(path);
  const lines = applyUnsetOps(applySeedOps(parseEnv(text), ops), unsetKeys);
  await fs.writeFileAtomic(path, serializeEnv(lines), ENV_MODE);
}

/**
 * The fresh-install path's first half: `cp .env.prod.example .env` byte for
 * byte, atomically at `0o600`. Callers apply generated/derived values after
 * with a separate `seedEnv`: install.sh's `cp` then `seed_kv` (298ff).
 */
export async function freshEnvFromExample(fs: FsPort, examplePath: string, envPath: string): Promise<void> {
  const text = await fs.readFile(examplePath);
  await fs.writeFileAtomic(envPath, text, ENV_MODE);
}
