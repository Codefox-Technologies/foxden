/**
 * Compose's env_file interpolation trap (install.sh:256-257, research notes
 * §2 traps).
 * Compose interpolates `env_file` values like `.env`/`environment:`, a bare
 * `$` starts a variable reference. A bcrypt hash's `$2a$14$...` is silently
 * stripped, so the container comes up healthy and rejects every password.
 * install.sh's fix, mirrored here: double every `$` to `$$` before writing,
 * since Compose collapses `$$` back to a literal `$`. `config set`/`import`
 * write through the same escape, and `config get` reads through the inverse,
 * so the value an operator types is the value they read back.
 */

/** Doubles every `$` for `env_file`: the write-side half. */
export function composeDollarEscape(value: string): string {
  return value.split("$").join("$$");
}

/** The same, for a source already written in `.env` syntax: `config import`
 * of a file that may be a copy of this box's own `.env`, where a `$$` is
 * already the file's spelling of one literal `$`. Doubling it again wrote
 * `$$$$`, which Compose hands the container as `$$`: the documented no-op
 * round trip silently broke an SMTP password. An operator who wants two
 * literal `$` in such a file writes `$$$$`, as Compose requires of any
 * env_file. */
export function composeDollarEscapeOnce(value: string): string {
  // One `$` or an already-doubled pair both come out as the one escaped form.
  return value.replace(/\$\$?/g, () => "$$");
}

/** Collapses `$$` back to `$`: what Compose's env_file interpolation does
 * when the container reads the value back. */
export function composeDollarUnescape(value: string): string {
  return value.split("$$").join("$");
}
