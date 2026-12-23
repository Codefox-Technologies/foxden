/**
 * What a server action hands back to its form. `error` is the refusal; `notice` speaks about a write that DID
 * land, so nobody repeats it; `ok` is success with nothing to say. Extras ride in `Extra`, error codes in `Code`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- `{}` is the identity for `&`
export type ActionState<Extra extends object = {}, Code extends string = string> = {
  ok?: boolean;
  error?: Code;
  notice?: string;
} & Extra;

/**
 * A service's own refusal should reach the form; a driver error (constraint, SQL, host) must not. It is told apart
 * by the driver's shape. drizzle puts it on `.cause`, with the SQL and bound params in its own message, so the
 * chain is walked.
 */

/** Shallow enough that a cyclic chain cannot spin. */
const MAX_CAUSE_DEPTH = 4;

interface DriverErrorShape {
  code?: unknown;
  severity?: unknown;
  constraint_name?: unknown;
}

/** True for anything postgres.js raised, server-side or connection-side. */
function looksLikeDriverError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; code?: unknown; severity?: unknown; address?: unknown; errno?: unknown };
  if (e.name === "PostgresError") return true;
  // A SQLSTATE is five characters; `severity` accompanies it on server errors.
  if (typeof e.code === "string" && e.code.length === 5 && typeof e.severity === "string") return true;
  // Connection failures: `code`/`errno` are the same syscall string, plus a host.
  if (typeof e.code === "string" && e.code === e.errno && typeof e.address === "string") return true;
  return false;
}

/**
 * Unwraps drizzle's wrapper. `null` when there is no driver error in the chain: a service's own refusal, which
 * callers are meant to show.
 */
export function driverErrorOf(err: unknown): DriverErrorShape | null {
  let cur = err;
  for (let depth = 0; depth <= MAX_CAUSE_DEPTH; depth++) {
    if (looksLikeDriverError(cur)) return cur as DriverErrorShape;
    if (typeof cur !== "object" || cur === null) return null;
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

/** True for anything postgres.js raised, however many wrappers deep. */
export function isDriverError(err: unknown): boolean {
  return driverErrorOf(err) !== null;
}

/** SQLSTATE 23505. For the caller to HANDLE: only it knows how to say "somebody else already has that value". */
export function isUniqueViolation(err: unknown): boolean {
  return driverErrorOf(err)?.code === "23505";
}

/**
 * The row a write points at is gone, or is still pointed at. Postgres 18 and newer give an ON DELETE RESTRICT
 * refusal its own code, 23001, where 17 said 23503, so both are one.
 */
export function isForeignKeyViolation(err: unknown): boolean {
  const code = driverErrorOf(err)?.code;
  return code === "23503" || code === "23001";
}

/**
 * The index a 23505 names, or null. Postgres fills it in even for a bare unique index, so it tells WHICH
 * identifier clashed.
 */
export function violatedConstraint(err: unknown): string | null {
  const d = driverErrorOf(err);
  return typeof d?.constraint_name === "string" ? d.constraint_name : null;
}

/** The message to show for a caught error. Always logs a hidden one, so a real fault is never silent. */
export function actionError(err: unknown, fallback: string): { error: string } {
  if (isDriverError(err)) {
    console.error("[action] database error:", err);
    return { error: fallback };
  }
  if (err instanceof Error && err.message) return { error: err.message };
  console.error("[action] non-Error thrown:", err);
  return { error: fallback };
}
