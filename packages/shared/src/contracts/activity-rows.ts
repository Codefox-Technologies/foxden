/**
 * The product's half of `contracts/activity.ts` that needs no query builder: the position a page starts after, and
 * the answer built from a page of rows. `activity-read.ts` adds the window for a drizzle table on top of this; a
 * product that writes its SQL by hand (Arctic, on postgres.js) uses this module alone, so it reads the same
 * position and gives the same answer as every other product.
 *
 * The position is (time, id): the row's time to the microsecond, as text, with its id. A `Date` keeps milliseconds
 * only, and rows written in one transaction share a time, so a millisecond position would skip or repeat the rows
 * beside it. A position that does not decode starts from the first row, which is safe: Admin keeps an entry once.
 */

import { decodeCursor, encodeCursor } from "../list/cursor.ts";
import type { ActivityActorKind, ActivityEntry, ActivityRead } from "./activity.ts";

const MAX = 200;
const clip = (value: string | null | undefined): string | null => (value ? value.slice(0, MAX) : null);

/** What a product's row has to say to become an entry. */
export interface ActivityRow {
  id: string | number | bigint;
  at: Date;
  /** The row's time to the microsecond in UTC, selected beside it: `to_char(at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`. */
  key: string;
  action: string;
  actorKind: ActivityActorKind;
  actorRef?: string | null;
  subjectType?: string | null;
  subjectId?: string | null;
}

/** Where a page starts: the (time, id) after which rows are read, or null to read from the first row. */
export function activityPosition(after: string | null): { at: string; id: string } | null {
  const position = decodeCursor(after);
  return position && position !== "invalid" && position.k ? { at: position.k, id: position.id } : null;
}

/** The answer for a page of rows, oldest first: each as an entry, and the position after the last. */
export function activityAnswer(rows: readonly ActivityRow[]): ActivityRead {
  const entries: ActivityEntry[] = rows.map((row) => ({
    id: String(row.id).slice(0, MAX),
    at: row.at.toISOString(),
    action: row.action.slice(0, MAX) || "unknown",
    actor: { kind: row.actorKind, ref: clip(row.actorRef) },
    subject: { type: clip(row.subjectType), id: clip(row.subjectId) },
  }));
  const last = rows.at(-1);
  return { entries, next: last ? encodeCursor({ k: last.key, id: String(last.id) }) : null };
}
