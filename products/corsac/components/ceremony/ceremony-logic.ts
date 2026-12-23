/** insertedAt is a Date through RSC and a string from the action endpoints, so "inserted" is plain truthiness. */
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

/** The ceremony list also carries others' inserted values. */
export function ownFields<T extends CeremonyFieldLike>(fields: T[], recipientId: string): T[] {
  return fields.filter((f) => f.recipientId === recipientId);
}

/** Fields whose y differs by less than this are on the same line. A fraction of the page: about 8pt on Letter. */
const SAME_LINE_TOLERANCE = 0.01;

/**
 * Page, then line, then x. Sorting strictly by y would walk a side-by-side "Signature | Date" pair in the
 * order the builder placed them.
 */
function documentOrder(a: CeremonyFieldLike, b: CeremonyFieldLike): number {
  if (a.page !== b.page) return a.page - b.page;
  if (Math.abs(a.y - b.y) >= SAME_LINE_TOLERANCE) return a.y - b.y;
  return a.x - b.x;
}

/** Only ever a required field: optional ones are reached by tapping them. */
export function nextIncompleteField<T extends CeremonyFieldLike>(fields: T[]): T | null {
  const open = fields
    .filter((f) => f.required && !f.readOnly && !f.insertedAt)
    .sort(documentOrder);
  return open[0] ?? null;
}

/**
 * Read-only fields are left out: they are the sender's own values, with nothing to do. Optional fields are
 * counted, but finishing gates on required ones alone (canFinish).
 */
export function checklist<T extends CeremonyFieldLike>(fields: T[]): T[] {
  return fields.filter((f) => !f.readOnly).sort(documentOrder);
}

export function canFinish(fields: CeremonyFieldLike[]): boolean {
  return fields.every((f) => !f.required || f.insertedAt);
}
