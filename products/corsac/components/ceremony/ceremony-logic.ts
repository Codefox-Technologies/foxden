/**
 * Pure ceremony math shared by the recipient UI. No React, no fetch —
 * unit-tested directly (ceremony-logic.test.ts).
 *
 * Structural field type: the client sees FieldRow both RSC-serialized
 * (insertedAt: Date) and JSON-serialized from the action endpoints
 * (insertedAt: string), so "inserted" is plain truthiness.
 */
export interface CeremonyFieldLike {
  id: string;
  recipientId: string;
  type: string;
  page: number;
  x: number;
  y: number;
  required: boolean;
  readOnly: boolean;
  insertedAt: Date | string | null;
}

/** The recipient's own fields (the ceremony list also carries others' inserted values). */
export function ownFields<T extends CeremonyFieldLike>(fields: T[], recipientId: string): T[] {
  return fields.filter((f) => f.recipientId === recipientId);
}

/**
 * Two fields whose y differs by less than this are on the same visual line.
 * Coordinates are fractions of the page, so 0.01 is ~8pt on Letter — under a
 * line of body text, and far below anything a signer would read as "lower
 * down the page".
 */
export const SAME_LINE_TOLERANCE = 0.01;

/**
 * Document order: page, then reading order within the page (spec §5 guided walk).
 *
 * Sorting strictly by y walks a side-by-side pair — "Signature | Date", the
 * commonest layout on a signature block — in whatever order the builder
 * happened to place them, because their y almost never matches to the last
 * decimal. Treating a sub-line y difference as "same line" and falling through
 * to x makes the walk read left-to-right, which is what the signer sees.
 */
export function documentOrder(a: CeremonyFieldLike, b: CeremonyFieldLike): number {
  if (a.page !== b.page) return a.page - b.page;
  if (Math.abs(a.y - b.y) >= SAME_LINE_TOLERANCE) return a.y - b.y;
  return a.x - b.x;
}

/**
 * The guided walk's next stop: the first incomplete REQUIRED field in
 * document order. Optional fields are reachable by tapping them, but the
 * Start/Next pill only ever targets required ones.
 */
export function nextIncompleteField<T extends CeremonyFieldLike>(fields: T[]): T | null {
  const open = fields
    .filter((f) => f.required && !f.readOnly && !f.insertedAt)
    .sort(documentOrder);
  return open[0] ?? null;
}

/**
 * Every field the signer can act on, in document order — the checklist.
 *
 * Read-only fields are the sender's own pre-filled values: they render on the
 * page but there is nothing to do with them, so counting them would tell the
 * signer they have work left that does not exist.
 *
 * Optional fields ARE counted. They are the ones a signer most often misses,
 * and "3 of 5" that silently ignored two of the boxes on the page would be
 * the one number the page contradicts. Finishing still gates on required
 * fields alone (canFinish) — the checklist informs, it does not block.
 */
export function checklist<T extends CeremonyFieldLike>(fields: T[]): T[] {
  return fields.filter((f) => !f.readOnly).sort(documentOrder);
}

/** Finish stays disabled until every required field is inserted. */
export function canFinish(fields: CeremonyFieldLike[]): boolean {
  return fields.every((f) => !f.required || f.insertedAt);
}
