/**
 * A failed statement surfaces as drizzle's "Failed query: <sql>\nparams: <every bound value>": record
 * values, addresses, hashes and secret boxes. The text here is the SQLSTATE and Postgres' own message,
 * never the statement or its values.
 */
export function errorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e).slice(0, 500);
  if (/^Failed query:/.test(e.message)) {
    const pg = (e as { cause?: { code?: unknown; message?: unknown } }).cause;
    return `database error ${typeof pg?.code === "string" ? pg.code : "(no code)"}: ${String(pg?.message ?? "").slice(0, 300)}`;
  }
  return `${e.name}: ${e.message}`.slice(0, 2000);
}

/** Never the message the stack repeats. */
export function logError(scope: string, e: unknown): void {
  const frames = e instanceof Error && e.stack ? e.stack.split("\n").filter((l) => /^\s+at /.test(l)).slice(0, 12).join("\n") : "";
  console.error(`${scope}: ${errorText(e)}${frames ? `\n${frames}` : ""}`);
}

/** For a job's last_error; the error itself when it is already safe. */
export function storableError(e: unknown): unknown {
  return e instanceof Error && /^Failed query:/.test(e.message) ? new Error(errorText(e)) : e;
}

const refusedAt = new Map<string, number>();
/** The two hold different secrets, and asking again changes nothing. Logged once an hour per app. */
export function peerRefused(app: string, answer: { ok: boolean; status?: number }): boolean {
  if (answer.ok || answer.status !== 401) return false;
  if (Date.now() - (refusedAt.get(app) ?? -Infinity) >= 60 * 60_000) {
    refusedAt.set(app, Date.now());
    console.warn(`[${app}] refused this app's signature (401): the secret the two share is not the same on both sides`);
  }
  return true;
}
