/**
 * No query builder here: a product on plain SQL uses this alone.
 * The position is (time, id), the time to the microsecond as text: rows written in one transaction share a time,
 * so a millisecond position would skip or repeat some. A position that does not decode starts from the first row,
 * which is safe: Admin keeps an entry once.
 */

import { decodeCursor, encodeCursor } from "../list/cursor.ts";
import type { ActivityActorKind, ActivityEntry, ActivityRead } from "./activity.ts";

const MAX = 200;
const clip = (value: string | null | undefined): string | null => (value ? value.slice(0, MAX) : null);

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
