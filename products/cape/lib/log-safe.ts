/**
 * Full review (security M1): an error as it may go into a log line. drizzle's `DrizzleQueryError.message` is
 * `Failed query: <sql>\nparams: <params>` — the params can be a caller's number, a name, a note or transcript text, and
 * the container's log keeps them. For one of those this gives the database's own words (`cause.message`, which names
 * the table and the constraint, never a value) and its SQLSTATE; every other error is unchanged. With `stack`, the
 * frames follow, never the message they would have repeated.
 */
export function logSafe(error: unknown, opts: { stack?: boolean } = {}): string {
  if (!(error instanceof Error)) return String(error);
  if (!error.message.startsWith("Failed query:")) return opts.stack ? error.stack ?? error.message : error.message;
  const cause = error.cause instanceof Error ? error.cause : null;
  const code = (cause as { code?: unknown } | null)?.code;
  const line = `query failed${typeof code === "string" ? ` (${code})` : ""}: ${cause?.message ?? "no cause"}`;
  if (!opts.stack || !error.stack) return line;
  const frames = error.stack.indexOf("\n    at ");
  return frames < 0 ? line : line + error.stack.slice(frames);
}
