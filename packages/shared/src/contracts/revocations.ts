import { boundedArray } from "../validation/bounded-array-v4.ts";
/**
 * The pull half of revocation. Push can be lost, so every app also polls. The merge is idempotent and
 * order-independent, so retries, restarts and overlapping pollers converge.
 */

import { accessGrantedSchema, accessRevokedSchema } from "./events.ts";
import { z } from "zod/v4";

/** Opaque but ordered as a plain string: zero-padded, or a stored cursor would go backwards at a power of ten. */
export type RevocationCursor = string;

/** Covers `int8` max (19 digits). */
const CURSOR_DIGITS = 20;

export const REVOCATION_CURSOR_START: RevocationCursor = "0".repeat(CURSOR_DIGITS);

export const revocationCursorSchema = z
  .string()
  .regex(new RegExp(`^[0-9]{${CURSOR_DIGITS}}$`), "revocation_cursor_shape");

/** Throws rather than truncating — a wrong cursor silently skips revocations. */
export function encodeRevocationCursor(sequence: bigint | number): RevocationCursor {
  const n = typeof sequence === "bigint" ? sequence : BigInt(Math.trunc(sequence));
  if (n < 0n) throw new Error("revocation_cursor_negative");
  const digits = n.toString(10);
  if (digits.length > CURSOR_DIGITS) throw new Error("revocation_cursor_overflow");
  return digits.padStart(CURSOR_DIGITS, "0");
}

/** Derived from {@link accessRevokedSchema} so push and pull shapes cannot drift. */
export const revocationEntrySchema = accessRevokedSchema
  .omit({ v: true, source: true, type: true, emittedAt: true })
  .extend({ cursor: revocationCursorSchema });

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// Grants can be undone and re-issued, so status is the HIGHEST cursor per (identity, app). The endpoint's
// `?kinds=` defaults to `revoked`, for old consumers.

/** Derived from `access.granted` so push and pull shapes cannot drift. */
export const grantEntrySchema = accessGrantedSchema
  .omit({ v: true, source: true, type: true, emittedAt: true })
  .extend({ cursor: revocationCursorSchema });

export const accessChangeEntrySchema = z.discriminatedUnion("kind", [
  revocationEntrySchema.extend({ kind: z.literal("revoked") }),
  grantEntrySchema.extend({ kind: z.literal("granted") }),
]);

export type AccessChangeEntry = z.infer<typeof accessChangeEntrySchema>;

/** Poll from `nextCursor`, not the last entry: an empty page still advances. */
export const accessChangePageSchema = z.object({
  entries: boundedArray(accessChangeEntrySchema, 1000),
  nextCursor: revocationCursorSchema,
  servedAt: z.string().datetime(),
  /**
   * The feed position from which a removal switches the person off. Anyone removed at or before it is listed for an
   * Owner in Admin, and nothing is taken from them until the Owner says so. Absent: switch nobody off.
   */
  switchOffAfter: revocationCursorSchema.optional(),
});

export type AccessChangePage = z.infer<typeof accessChangePageSchema>;

export interface AccessChangeState {
  cursor: RevocationCursor;
  entries: readonly AccessChangeEntry[];
}

export function emptyAccessChangeState(): AccessChangeState {
  return { cursor: REVOCATION_CURSOR_START, entries: [] };
}

/** Idempotent, order-independent fold, keyed on `kind:id`: grants and revocations have separate id spaces. */
export function mergeAccessChanges(
  local: AccessChangeState,
  page: AccessChangePage,
): AccessChangeState {
  return mergeByKey(
    local,
    page,
    (entry) => `${entry.kind}:${entry.id}`,
    (a, b) => cmp(a.cursor, b.cursor) || cmp(a.kind, b.kind) || cmp(a.id, b.id),
  );
}

/** Lowest cursor wins on a key collision; the cursor only moves forward. */
function mergeByKey<E extends { cursor: RevocationCursor }>(
  local: { cursor: RevocationCursor; entries: readonly E[] },
  page: { nextCursor: RevocationCursor; entries: readonly E[] },
  keyOf: (entry: E) => string,
  order: (a: E, b: E) => number,
): { cursor: RevocationCursor; entries: E[] } {
  const byKey = new Map<string, E>();
  for (const entry of [...local.entries, ...page.entries]) {
    const key = keyOf(entry);
    const seen = byKey.get(key);
    if (!seen || entry.cursor < seen.cursor) byKey.set(key, entry);
  }
  return {
    cursor: page.nextCursor > local.cursor ? page.nextCursor : local.cursor,
    entries: [...byKey.values()].sort(order),
  };
}

/** Total order, so projection never depends on iteration order. */
export function beats(a: AccessChangeEntry, b: AccessChangeEntry): boolean {
  const byCursor = cmp(a.cursor, b.cursor);
  if (byCursor !== 0) return byCursor > 0;
  const byId = cmp(a.id, b.id);
  if (byId !== 0) return byId > 0;
  return a.kind === "revoked" && b.kind !== "revoked";
}
