import type { Id, RecordRow } from "@/lib/core/types";
import { keepLinkCells } from "./link-chips";
import type { UiState } from "./run";

/** `values` is keyed by field KEY in API form. */
export function patchRow(row: RecordRow, column: string, value: unknown): RecordRow {
  if (column === "title") return { ...row, title: String(value ?? "") };
  return { ...row, values: { ...row.values, [column]: value ?? null } };
}

/** By the version it left; and how many of its writes are still out. */
const turns = new Map<Id, Promise<number>>();
const out = new Map<Id, number>();

/**
 * One person's writes to one record go one after another, each checked against the version the one before
 * it left, or a second cell filled in early would be refused as somebody else's change. Another person's
 * edit still conflicts.
 */
export function inTurn<R extends UiState<RecordRow>>(save: (input: unknown) => Promise<R>) {
  return <I extends { recordId: Id; expectedVersion?: number }>(input: I): Promise<R> => {
    const { recordId: id, expectedVersion: seen } = input;
    const before = turns.get(id) ?? Promise.resolve(0);
    out.set(id, (out.get(id) ?? 0) + 1);
    const sent = before.then((left) => save(seen === undefined ? input : { ...input, expectedVersion: Math.max(seen, left) }))
      .finally(() => { out.set(id, out.get(id)! - 1); });
    turns.set(id, before.then((left) => sent.then((r) => Math.max(left, r.data?.version ?? 0), () => left)));
    return sent;
  };
}

/**
 * The server's row, unless a later edit of `column` is still out (its cells stay as typed). Refused, that
 * one cell goes back and the rest stay.
 */
export function answered(now: RecordRow, before: RecordRow, column: string, result: UiState<RecordRow> & { current?: RecordRow }): RecordRow {
  const theirs = result.data ?? result.current;
  if (!theirs) return patchRow(now, column, column === "title" ? before.title : before.values[column]);
  return out.get(now.id) ? { ...now, version: theirs.version } : keepLinkCells(now, theirs);
}

export interface Settlement { row: RecordRow; toast: { message: string; tone: "info" | "danger" } | null; retry: boolean }

/**
 * A conflict shows the newer row (never ours as if saved) and offers a retry; anything else puts the row
 * back as it was.
 */
export function settle(before: RecordRow, result: UiState<RecordRow> & { current?: RecordRow }): Settlement {
  if (result.ok && result.data) return { row: result.data, toast: null, retry: false };
  if (result.code === "version_conflict" && result.current) return { row: result.current, toast: { message: result.error ?? "", tone: "info" }, retry: true };
  return { row: before, toast: { message: result.error ?? "Not saved. Try again.", tone: "danger" }, retry: false };
}
