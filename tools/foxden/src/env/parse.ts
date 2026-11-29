/**
 * Order- and comment-preserving `.env` model (install.sh's `seed_kv` in TS):
 * lines are `kv` or `other`, and serialize back byte-faithfully untouched.
 * `KEY=` matches the manifest schema's own key shape, DIGITS INCLUDED. It was
 * `/^[A-Z_]+=/`: narrower, to match a drift test that could not see a digit
 * either: and the two were widened at different times: the test in audit 07
 * (7.16), this in 2026-09-10. Between them, five contract keys
 * (`GOOGLE_SA_KEY_BASE64`, `ACQUISITION_V2`, Arctic's three digit-bearing SSO keys)
 * parsed as `other`, so no seed op could target them: `config list` called a
 * key that IS set on the production Fennec box "never set here", and a `set`
 * would have appended a second line rather than replacing the first.
 * Values are raw: no unquoting, no trimming, as Compose's env_file loader and
 * install.sh's sed treat them.
 */

export interface KvLine {
  kind: "kv";
  key: string;
  value: string;
  raw: string;
}

export interface OtherLine {
  kind: "other";
  raw: string;
}

export type EnvLine = KvLine | OtherLine;

// Leading whitespace and an `export ` prefix are Compose's as much as a bare
// `KEY=`; a pattern without them called `export FOO=bar` absent, and `set`
// appended a second FOO. `raw` keeps the prefix; a rewrite drops it.
const KV_PATTERN = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=(.*)$/;

/** Builds a `kv` line from a key/value pair, keeping `raw` in sync. */
export function kvLine(key: string, value: string): KvLine {
  // One line is one variable: a line break would inject further `KEY=value`
  // lines (a second AUTH_SECRET) into the file containers read.
  if (/[\r\n]/.test(key) || /[\r\n]/.test(value)) {
    throw new Error(`foxden: .env value for ${key.split(/[\r\n]/)[0]} contains a line break; a value is one line`);
  }
  return { kind: "kv", key, value, raw: `${key}=${value}` };
}

/** Splits `.env` into lines; split/join on "\n" is an exact inverse for LF text. */
export function parseEnv(text: string): EnvLine[] {
  return text.split("\n").map((line): EnvLine => {
    // A Windows-touched file ends lines in `\r`, which the pattern never
    // matches: every key read as unset and a re-run regenerated every secret.
    const raw = line.endsWith("\r") ? line.slice(0, -1) : line;
    const match = raw.match(KV_PATTERN);
    if (match) {
      return { kind: "kv", key: match[1]!, value: match[2]!, raw };
    }
    return { kind: "other", raw };
  });
}

/** Rebuilds `.env` from each line's `raw`, so a round-trip is byte-identical. */
export function serializeEnv(lines: readonly EnvLine[]): string {
  return lines.map((l) => l.raw).join("\n");
}

/** What a raw `.env` value means, the way Compose's env_file loader reads it:
 * a value opening with one of `'`/`"` runs to the matching quote and anything
 * after it is dropped; otherwise a `#` that opens the value or follows
 * whitespace starts a comment. Trimmed last, so a value that is only padding
 * reads as blank. `parseEnv` stays raw: this is for reading, never for
 * rewriting a line. */
export function effectiveValue(raw: string): string {
  const v = raw.trim();
  const q = v[0];
  if (q === '"' || q === "'") {
    const close = v.indexOf(q, 1);
    if (close > 0) return v.slice(1, close).trim();
  }
  const hash = v.search(/(^|\s)#/);
  return (hash === -1 ? v : v.slice(0, hash)).trim();
}

/** True when a raw value means nothing: empty, padding, `""`, or a comment.
 * `KEY= # set me` is blank; a check reading the bytes would call it set. */
export function isBlankValue(raw: string): boolean {
  return effectiveValue(raw) === "";
}

/** Every `KEY=value` in a `.env`, values effective, the LAST duplicate
 * winning: which is what Compose hands the container. Accepts an optional
 * `export ` prefix and leading whitespace, both of which Compose tolerates. */
export function readEnvValues(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\r$/, "").trimStart().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    out.set(key, effectiveValue(line.slice(eq + 1)));
  }
  return out;
}
