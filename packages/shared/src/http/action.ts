/**
 * What a server action hands back to its form, suite-wide. `error` is the
 * refusal (announced assertively and focused by `ActionForm`); `notice` speaks
 * about a write that DID land, politely, so nobody clicks again and duplicates
 * it; `ok` is success with nothing to say. Extras ride in `Extra`, a closed set
 * of error codes in `Code`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- `{}` is the identity for `&`
export type ActionState<Extra extends object = {}, Code extends string = string> = {
  ok?: boolean;
  error?: Code;
  notice?: string;
} & Extra;

/**
 * **actionError.** Services throw deliberate, written-for-a-person refusals and
 * those should reach the form; a postgres.js driver error (constraint, SQL,
 * host) must not. So it discriminates by the driver's shape, not an allow-list
 * of strings. drizzle wraps driver errors in a plain `Error` with the shape on
 * `.cause` (and the SQL plus bound params in its message), so the chain is walked.
 */

/** How far down `.cause` to look. Deep enough for a wrapper of a wrapper, shallow enough that a cyclic chain cannot spin. */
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
 * The driver error inside whatever was thrown, unwrapping drizzle's wrapper.
 * `null` when there is no driver error in the chain — i.e. a service's own
 * deliberate refusal, which callers are meant to show.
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

/**
 * A unique-index violation (SQLSTATE 23505) — the one driver error a caller
 * routinely wants to HANDLE rather than hide, because it means "somebody else
 * already has that value" and only the caller knows how to say so.
 */
export function isUniqueViolation(err: unknown): boolean {
  return driverErrorOf(err)?.code === "23505";
}

/**
 * A foreign-key violation (SQLSTATE 23503): the row a write points at is not
 * there (deleted, or never was) or is still pointed at. Like a unique
 * violation, it is the caller's to answer ("that file is gone"), and it walks
 * drizzle's `.cause` the same way, so a wrapped one is never missed.
 */
export function isForeignKeyViolation(err: unknown): boolean {
  return driverErrorOf(err)?.code === "23503";
}

/**
 * The index a 23505 names, or null. Postgres fills `constraint_name` in even
 * for a bare unique index, so this is how a caller tells WHICH identifier
 * clashed instead of guessing at an order.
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
