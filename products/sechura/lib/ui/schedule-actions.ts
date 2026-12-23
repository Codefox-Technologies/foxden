import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { recordAbsence, removeAbsence, setCapacity } from "@/lib/core/capacity/commands";
import { addDays, diffDays, isDay, zonedParts, zonedToInstant, type Day } from "@/lib/core/capacity/time";
import { DomainError, notFound } from "@/lib/core/errors";
import { updateRecord } from "@/lib/core/records/commands";
import { getRecord } from "@/lib/core/records/read";
import type { Id, RecordRow } from "@/lib/core/types";
import { one } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { context } from "./board-data";
import { peopleDirectory } from "./directory";
import { runCommand, runConfig, type UiState } from "./run";

/**
 * A move is exactly one `updateRecord` (start and row together), with the version the board was read at.
 * The fields it writes come from the SAVED view on the server, never from the browser.
 */
export interface MoveInput {
  board: string;
  view: string;
  recordId: Id;
  expectedVersion: number;
  /** "" = unassigned, null = the unscheduled tray. */
  fromRow: string | null;
  /** "" = unassigned. */
  toRow: string;
  /** A day, and for a timed job on a one-day board, the hour. */
  day: Day;
  hour?: number;
}

const DEFAULT_HOUR = 9;
const invalid = (m: string) => new DomainError("validation", m);

export async function moveJob(actor: Actor, input: MoveInput): Promise<UiState<RecordRow>> {
  return runCommand(actor, async (ctx) => {
    const { tx } = ctx;
    if (!isDay(input.day)) throw invalid("Pick a day to move it to.");
    if (input.hour !== undefined && !(Number.isInteger(input.hour) && input.hour >= 0 && input.hour <= 23)) throw invalid("Pick an hour to move it to.");
    if (input.toRow !== "" && !isUuid(input.toRow)) throw notFound("row");
    const { board, defs, view } = await context(tx, actor, input.board, { view: input.view });
    if (view.key !== input.view || view.kind !== "dispatch" || !view.definition.dispatch) throw notFound("view");
    const s = view.definition.dispatch;
    const rowField = defs.fields.find((f) => f.key === s.rowField && !f.archivedAt);
    const start = defs.fields.find((f) => f.key === s.startField && !f.archivedAt);
    if (!rowField || !start) throw invalid("This dispatch board's fields have changed. Reload it.");

    const current = await getRecord(tx, actor, input.recordId); // not_found when unreadable
    if (current.record.boardId !== board.id) throw notFound();
    const values = current.record.values;
    const set: Record<string, unknown> = {};

    // Keep a timed job's time of day on a day move, and a range's length.
    const tz = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${actor.principal.workspaceId}`))?.timezone ?? "Europe/London";
    if (start.type === "datetime") {
      const old = typeof values[start.key] === "string" ? zonedParts(Date.parse(values[start.key] as string), tz) : null;
      const hour = input.hour ?? old?.hour ?? DEFAULT_HOUR;
      const minute = input.hour !== undefined ? 0 : old?.minute ?? 0;
      set[start.key] = new Date(zonedToInstant(input.day, hour, minute, tz)).toISOString();
    } else if (start.type === "date") {
      set[start.key] = input.day;
    } else {
      const old = values[start.key] as { start: Day; end: Day } | null;
      set[start.key] = { start: input.day, end: addDays(input.day, old ? diffDays(old.start, old.end) : 0) };
    }

    // Swap the row it came from for the one it's dropped on. The waiting list doesn't say who a job is for, so
    // one given a time from there without a row keeps whoever it has.
    if (input.fromRow !== input.toRow && !(input.fromRow === null && input.toRow === "")) {
      if (rowField.type === "person") {
        if (input.toRow && !(await peopleDirectory(tx, actor)).some((p) => p.id === input.toRow)) throw notFound("person");
        set[rowField.key] = input.toRow || null;
      } else {
        const now = rowField.type === "people" ? ((values[rowField.key] as Id[] | null) ?? []) : (current.links[rowField.key] ?? []).map((l) => l.id);
        if (rowField.type === "people" && input.toRow && !(await peopleDirectory(tx, actor)).some((p) => p.id === input.toRow)) throw notFound("person");
        // A single-target link replaces; otherwise swap one for the other.
        const kept = rowField.type === "link" && rowField.options.many === false ? [] : now.filter((id) => id !== input.fromRow);
        const next = input.toRow && !kept.includes(input.toRow) ? [...kept, input.toRow] : kept;
        set[rowField.key] = next.length ? next : null;
      }
    }
    return updateRecord(ctx, { recordId: input.recordId, seenVersion: input.expectedVersion, set });
  });
}

export function saveCapacity(actor: Actor, input: { principalId: Id; hours: number[] }) {
  return runConfig((tx) => setCapacity(tx, actor, input));
}

export function addAbsence(actor: Actor, input: { principalId: Id; start: string; end: string }) {
  return runConfig((tx) => recordAbsence(tx, actor, input));
}

export function deleteAbsence(actor: Actor, input: { absenceId: Id }): Promise<UiState<void>> {
  return runConfig((tx) => removeAbsence(tx, actor, input));
}
