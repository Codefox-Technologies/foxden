import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { fieldReadOnly } from "@/lib/access/decision";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { fieldType, isComputed } from "@/lib/core/fields/registry";
import { createRecord, updateRecord, type CommandContext } from "@/lib/core/records/commands";
import { HIDDEN } from "@/lib/core/records/bulk";
import { getRecord } from "@/lib/core/records/read";
import type { Condition } from "@/lib/core/query/ast";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { isUuid } from "@/lib/ids";
import { parseCell } from "@/lib/io/cells";
import { unguard } from "@/lib/io/csv";
import { cellResolver } from "@/lib/io/resolver";
import { withCommandTx, type Tx } from "@/lib/db/tx";
import { context } from "./board-data";
import { groupCondition } from "./sections";
import { toUiError, type UiState } from "./run";
import type { Params } from "./view-state";

/**
 * A paste accepts exactly what an import does (lib/io/cells). A cell that doesn't parse is left as it was
 * and reported by position, never dropped silently. A select's unknown label is never added here: it comes
 * back in `missingOptions` for the change-set path.
 * ONE command transaction with a savepoint per row, so a refused row is rolled back alone and the paste is
 * one undo step. Rows past the target rows are new records, taking the group's value and the filter's
 * plain "is" values.
 */
export const PASTE_MAX_ROWS = 500;
/** Without asking first. */
export const PASTE_CONFIRM_NEW = 200;
const MAX_CELLS = 20_000;

export interface PasteInput {
  board: string;
  params: Params;
  /** Top to bottom as shown, the anchor row first. */
  recordIds: Id[];
  /** Left to right: "title" or field keys. */
  columns: string[];
  /** Rows past `recordIds` create records. */
  grid: string[][];
  /** New records take its value. */
  group?: { key: unknown };
  confirmed?: boolean;
}
export interface CellFailure { row: number; col: number; message: string }
export type PasteResult =
  | { status: "confirm"; creates: number }
  | { status: "done"; changed: number; created: Id[]; failed: CellFailure[]; missingOptions: Array<{ field: string; labels: string[] }> };

const READ_ONLY_ATTRS = new Set(["number", "created_at", "updated_at", "client_account"]); // An admin sets it on the record
const NO_CELLS = new Set(["file", "signature", "button", "time_tracking"]);

function writable(defs: ObjectTypeDef, key: string): FieldDef | "title" | string {
  if (key === "title") return "title";
  if (READ_ONLY_ATTRS.has(key)) return "That column can't be changed.";
  const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
  if (!f) return "That column isn't on this board.";
  if (isComputed(f)) return `${f.name} is calculated, so it can't be pasted into.`;
  if (f.conversionId) return `${f.name} is being converted right now.`;
  if (NO_CELLS.has(f.type) || fieldType(f.type).storage === "none" || f.options.inverseOf) return `${f.name} can't be pasted into.`;
  return f;
}

/**
 * So what is added to a filtered view stays in it. "Me" is whoever adds it. A field this person may not
 * set is left out. Of an "any of these", the first that can be set, unless a new record meets one as it
 * is.
 */
export function filterValues(defs: ObjectTypeDef, c: Condition | null, actor: Actor, scope: AccessScope): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!c) return out;
  for (const part of "all" in c ? c.all : [c]) {
    if ("any" in part) {
      const sets = part.any.map((x) => ("op" in x ? filterValues(defs, x, actor, scope) : {}));
      if (!part.any.some((x, i) => metWhenNew(defs, x, sets[i]!))) for (const [k, v] of Object.entries(sets.find((x) => Object.keys(x).length) ?? {})) out[k] ??= v;
      continue;
    }
    if (!("op" in part) || !("field" in part.left)) continue;
    const { field } = part.left;
    const f = defs.fields.find((x) => x.key === field);
    if (!f || f.archivedAt || isComputed(f) || fieldReadOnly(scope, f.id)) continue;
    const many = ["people", "multi_select", "tags"].includes(f.type);
    if (part.op !== (many ? "contains" : "eq")) continue;
    const right = part.right;
    const value = right && typeof right === "object" && "binding" in right && right.binding === "me" ? actor.principal.id : right;
    if (value === null || value === undefined || typeof value === "object") continue;
    // Two "includes" on one field are both met.
    out[f.key] = many ? [...((out[f.key] as unknown[] | undefined) ?? []), value] : value;
  }
  return out;
}

/** `set`: the value that would meet it. */
function metWhenNew(defs: ObjectTypeDef, c: Condition, set: Record<string, unknown>): boolean {
  if (!("op" in c) || !("field" in c.left)) return false;
  const { field } = c.left;
  const f = defs.fields.find((x) => x.key === field);
  if (!f) return false;
  const first = f.type === "status" ? (defs.stages.get(f.id) ?? []).find((s) => s.category === "open" && !s.archivedAt) : undefined;
  const starts = f.defaultValue ?? first?.key ?? null;
  return c.op === "is_empty" ? starts === null : field in set && (set[field] === starts || set[field] === first?.id);
}

export async function pasteCells(actor: Actor, input: PasteInput): Promise<UiState<PasteResult>> {
  try {
    if (actor.channel !== "ui") throw new DomainError("forbidden", "That can only be done from the app.");
    if (!input.grid.length || !input.columns.length) throw new DomainError("validation", "There's nothing to paste.");
    if (input.grid.length > PASTE_MAX_ROWS)
      throw new DomainError("validation", `Paste at most ${PASTE_MAX_ROWS} rows at a time. For more, import a file.`);
    if (input.grid.length * input.columns.length > MAX_CELLS) throw new DomainError("validation", "That's too many cells to paste at once.");
    if (!input.recordIds.every(isUuid)) throw new DomainError("validation", "That paste wasn't understood.");
    const creates = Math.max(0, input.grid.length - input.recordIds.length);
    if (creates > PASTE_CONFIRM_NEW && !input.confirmed) return { ok: true, data: { status: "confirm", creates } };
    return { ok: true, data: await withCommandTx((tx) => paste(tx, actor, input)) };
  } catch (e) {
    return toUiError(e);
  }
}

async function paste(tx: Tx, actor: Actor, input: PasteInput): Promise<PasteResult> {
  const { board, defs, state } = await context(tx, actor, input.board, input.params);
  const scope = await loadAccessScope(tx, actor);
  const resolver = await cellResolver(tx, actor, scope);
  const ctx: CommandContext = { tx, actor, cause: "command" };
  const cols = input.columns.map((k) => writable(defs, k));
  const failed: CellFailure[] = [];
  const missing = new Map<string, Set<string>>();
  let changed = 0;
  const created: Id[] = [];

  // Never over a pasted cell.
  let preset: Record<string, unknown> = {};
  if (creates(input)) {
    preset = filterValues(defs, state.filter, actor, scope);
    if (input.group && state.groupBy && "field" in state.groupBy) {
      const g = groupCondition(defs, state.groupBy, input.group.key);
      if ("op" in g && g.op === "eq") preset[state.groupBy.field] = g.right;
    }
  }

  for (const [r, cells] of input.grid.entries()) {
    const recordId = input.recordIds[r];
    const set: Record<string, unknown> = {};
    const clear: string[] = [];
    let title: string | undefined;
    const tried: number[] = [];
    for (const [c, text] of cells.slice(0, cols.length).entries()) {
      const col = cols[c]!;
      if (typeof col === "string" && col !== "title") { failed.push({ row: r, col: c, message: col }); continue; }
      const raw = String(text ?? "");
      if (col === "title") {
        const t = unguard(raw.trim()).replace(/[\r\n\t]+/g, " ").trim(); // A copied "'=x" is "=x" again
        if (!t) { failed.push({ row: r, col: c, message: "A record needs a title." }); continue; }
        title = t;
        tried.push(c);
        continue;
      }
      const f = col as FieldDef;
      const parsed = await parseCell(defs, f, raw, resolver);
      if (!parsed.ok) { failed.push({ row: r, col: c, message: parsed.message }); continue; }
      const empty = parsed.value === null || parsed.value === undefined || (Array.isArray(parsed.value) && !parsed.value.length);
      if (empty && f.required && f.type !== "checkbox") { failed.push({ row: r, col: c, message: `${f.name} is required.` }); continue; }
      if (!empty) {
        const check = fieldType(f.type).parse(parsed.value, f, { stages: defs.stages.get(f.id) ?? [] });
        if (!check.ok) {
          failed.push({ row: r, col: c, message: check.message });
          if (["select", "multi_select", "tags"].includes(f.type)) {
            const known = new Set((f.options.choices ?? []).map((x) => x.label.toLowerCase()));
            for (const l of Array.isArray(parsed.value) ? parsed.value : [parsed.value])
              if (typeof l === "string" && !known.has(l.trim().toLowerCase())) (missing.get(f.key) ?? missing.set(f.key, new Set()).get(f.key)!).add(l.trim());
          }
          continue;
        }
      }
      if (empty) clear.push(f.key); else set[f.key] = parsed.value;
      tried.push(c);
    }
    if (!tried.length) continue;
    try {
      await tx.transaction(async (sp) => {
        const c2 = { ...ctx, tx: sp };
        if (recordId) {
          // Through access first: an unreadable row (or one on another board) is not_found, never why.
          const v = await getRecord(sp, actor, recordId);
          if (v.record.boardId !== board.id) throw new DomainError("not_found", HIDDEN);
          await updateRecord(c2, { recordId, ...(title !== undefined ? { title } : {}), set, clear });
          changed++;
        } else {
          const made = await createRecord(c2, { board: board.key, title: title ?? `New ${defs.name.toLowerCase()}`, values: { ...preset, ...set } });
          created.push(made.id);
        }
      });
    } catch (e) {
      if (!isDomainError(e)) throw e;
      const message = e.code === "not_found" ? HIDDEN : e.code === "forbidden" ? "You can't change this record." : e.message;
      for (const c of tried) failed.push({ row: r, col: c, message });
    }
  }
  return {
    status: "done", changed, created, failed: failed.slice(0, 2_000),
    missingOptions: [...missing].map(([field, labels]) => ({ field, labels: [...labels].slice(0, 50) })),
  };
}

const creates = (input: PasteInput) => input.grid.length > input.recordIds.length;
