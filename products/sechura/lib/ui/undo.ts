import type { Actor } from "@/lib/access/actor";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { discardTop, undoEntry, undoLast, type ConflictChoice, type UndoConflict, type UndoDirection, type UndoOutcome } from "@/lib/core/undo/undo";
import { withReadSnapshot, type Tx } from "@/lib/db/tx";
import { formatMoney } from "@/components/fields/format";
import { peopleDirectory, teamDirectory } from "./directory";
import { runCommand, type UiState } from "./run";

/**
 * A conflict's values are written out for a person; only records the undo already proved readable are ever
 * described.
 */
export interface ConflictView extends UndoConflict { currentText?: string; wantedText?: string }
export type UndoResult =
  | Exclude<UndoOutcome, { status: "conflict" }>
  | (Omit<Extract<UndoOutcome, { status: "conflict" }>, "conflicts"> & { conflicts: ConflictView[] });

export async function runUndo(actor: Actor, input: { direction: UndoDirection; choices?: Record<string, ConflictChoice>; entryId?: number }): Promise<UiState<UndoResult>> {
  // An undo, whatever `direction` says.
  const res = await runCommand(actor, (ctx) => input.entryId !== undefined
    ? undoEntry(ctx, { entryId: input.entryId, choices: input.choices })
    : undoLast(ctx, input));
  if (!res.ok || res.data?.status !== "conflict") return res as UiState<UndoResult>;
  const outcome = res.data;
  const conflicts = await withReadSnapshot((tx) => describeConflicts(tx, actor, outcome.conflicts));
  return { ok: true, data: { ...outcome, conflicts } };
}

export function skipUndo(actor: Actor, direction: UndoDirection): Promise<UiState<boolean>> {
  return runCommand(actor, (ctx) => discardTop(ctx, direction));
}

async function describeConflicts(tx: Tx, actor: Actor, conflicts: UndoConflict[]): Promise<ConflictView[]> {
  const defsByRecord = new Map<Id, ObjectTypeDef>();
  const people = new Map((await peopleDirectory(tx, actor)).map((p) => [p.id, p.name]));
  const teams = new Map((await teamDirectory(tx, actor)).map((t) => [t.id, t.name]));
  const out: ConflictView[] = [];
  for (const c of conflicts) {
    if (!("current" in c) && !("wanted" in c)) { out.push(c); continue; }
    let defs = defsByRecord.get(c.recordId);
    if (!defs) {
      const typeId = await typeOfRecord(tx, actor.principal.workspaceId, c.recordId);
      if (typeId) defsByRecord.set(c.recordId, (defs = await loadTypeDefs(tx, typeId)));
    }
    const f = defs?.fields.find((x) => x.key === c.fieldKey) ?? null;
    const text = (v: unknown) => describe(defs, f, c.fieldKey, v, people, teams);
    out.push({ ...c, currentText: text(c.current), wantedText: text(c.wanted) });
  }
  return out;
}

function describe(defs: ObjectTypeDef | undefined, f: FieldDef | null, key: string, v: unknown, people: Map<Id, string>, teams: Map<Id, string>): string {
  if (key === "archived_at") return v ? "Archived" : "Not archived";
  if (v === null || v === undefined || (Array.isArray(v) && !v.length)) return "Empty";
  if (!f) return String(v);
  const one = (x: unknown): string => {
    const id = String(x);
    switch (f.type) {
      case "status": return defs?.stages.get(f.id)?.find((s) => s.key === id)?.label ?? id;
      case "select": case "multi_select": case "tags": return f.options.choices?.find((c) => c.id === id)?.label ?? id;
      case "person": case "people": return people.get(id) ?? "Someone";
      case "team": return teams.get(id) ?? "A team";
      case "checkbox": return x ? "Ticked" : "Not ticked";
      case "currency": return formatMoney(Number(x), f.options.currency ?? "GBP");
      default:
        if (f.type === "date_range") { const r = x as { start: string; end: string }; return `${r.start} – ${r.end}`; }
        return typeof x === "object" ? JSON.stringify(x) : id;
    }
  };
  return Array.isArray(v) ? v.map(one).join(", ") : one(v);
}
