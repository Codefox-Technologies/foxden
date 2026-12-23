import type { FieldDef, ObjectTypeDef, StageDef } from "@/lib/core/types";
import { convertsTo } from "./field-kinds";
import { CHIP_COLOURS } from "@/lib/core/fields/colours";
import { VIEW_ATTR_COLUMNS } from "@/lib/core/views/types";
import { fieldKey } from "./keys";
import { newColumnOps } from "./board-builder";

/**
 * Pure, client side. lib/ui/configure.ts checks the ops are about the board, and lib/changesets validates
 * and authorises them.
 */
type Op = Record<string, unknown>;

/**
 * Every field of the type, archived ones too, and the record attributes a view names as columns: a field
 * keyed `number` is read as the record's ID by every view and never shows.
 */
export const VIEW_ATTRS = VIEW_ATTR_COLUMNS; // The server refuses them too (lib/core/schema/commands.ts)
export const takenKeys = (defs: ObjectTypeDef) => [...defs.fields.map((f) => f.key), ...VIEW_ATTRS];

/** Named `name`, or after its kind. */
export function addColumnOps(defs: ObjectTypeDef, input: { name: string; type: string; currency?: string; target?: string; targetBoards?: string[]; choices?: string }): { key: string; ops: Op[] } {
  const ops = newColumnOps(defs.key, takenKeys(defs), {
    name: input.name, type: input.type, choices: input.choices ?? "", currency: input.currency ?? "", target: input.target ?? "", targetBoards: input.targetBoards,
  });
  return { key: ops[0]!.key as string, ops };
}

/** Its options and labels, never its values. */
export function duplicateColumnOps(defs: ObjectTypeDef, f: FieldDef): { key: string; ops: Op[] } {
  const name = `${f.name} (copy)`.slice(0, 200);
  const key = fieldKey(name, takenKeys(defs));
  const options: Record<string, unknown> = {};
  if (f.options.choices) options.choices = f.options.choices.filter((c) => !c.archived).map((c) => ({ label: c.label, colour: c.colour }));
  if (f.options.unit) options.unit = f.options.unit;
  if (f.options.clock) options.clock = f.options.clock;
  if (f.options.watch) options.watch = f.options.watch.map((id) => defs.fields.find((x) => x.id === id)?.key ?? id);
  if (f.options.currency) options.currency = f.options.currency;
  if (f.options.decimals !== undefined) options.decimals = f.options.decimals;
  if (f.options.max !== undefined) options.max = f.options.max;
  const ops: Op[] = [{ op: "create_field", objectType: defs.key, key, name, type: f.type, ...(Object.keys(options).length ? { options } : {}), ...(f.description ? { description: f.description } : {}) }];
  if (f.type === "status") {
    for (const [i, s] of [...(defs.stages.get(f.id) ?? [])].filter((x) => !x.archivedAt).sort((a, b) => a.position - b.position).entries())
      ops.push({ op: "create_stage", objectType: defs.key, field: key, key: s.key, label: s.label, colour: s.colour, category: s.category, position: i });
  }
  return { key, ops };
}

export interface Label { id: string | null; key?: string; label: string; colour: string; category?: "open" | "waiting" | "done" | "cancelled"; archived: boolean }

export function labelsOf(defs: ObjectTypeDef, f: FieldDef): Label[] {
  if (f.type === "status") {
    return [...(defs.stages.get(f.id) ?? [])].sort((a, b) => a.position - b.position)
      .map((s: StageDef) => ({ id: s.id, key: s.key, label: s.label, colour: s.colour, category: s.category, archived: !!s.archivedAt }));
  }
  return (f.options.choices ?? []).map((c) => ({ id: c.id, label: c.label, colour: c.colour ?? "grey", archived: !!c.archived }));
}

/**
 * `after`'s order is the new order. A dropdown sends its full choice list (ids kept, so renames keep their
 * records); a status its stage operations.
 */
/** One change is named, several counted. Matched by id; a new label has none. */
export function labelEditSummary(f: Pick<FieldDef, "name">, before: Label[], after: Label[]): string {
  const said: string[] = [];
  const added = after.filter((a) => (!a.id || !before.some((x) => x.id === a.id)) && a.label.trim()).map((a) => a.label.trim());
  for (const a of after) {
    const b = a.id ? before.find((x) => x.id === a.id) : undefined;
    if (!b) continue;
    if (a.archived !== b.archived) said.push(`${a.archived ? "Archived" : "Restored"} ${b.label}`);
    else if (a.label.trim() !== b.label) said.push(`Renamed ${b.label} to ${a.label.trim()}`);
    else if (a.colour !== b.colour) said.push(`Recoloured ${b.label}`);
    else if ((a.category ?? null) !== (b.category ?? null)) said.push(`${b.label} now counts as ${a.category}`);
  }
  if (added.length && !said.length) return added.length <= 2 ? `Added ${added.join(" and ")} to ${f.name}` : `Added ${added.length} labels to ${f.name}`;
  if (added.length) said.push(...added.map((l) => `Added ${l}`));
  if (said.length === 1) return said[0]!;
  const moved = said.length === 0 && after.some((a, i) => a.id !== (before[i]?.id ?? null));
  return said.length ? `Changed ${said.length} ${f.name} labels` : moved ? `Reordered the ${f.name} labels` : `Edited the ${f.name} labels`;
}

export function labelEditOps(defs: ObjectTypeDef, f: FieldDef, before: Label[], after: Label[]): Op[] {
  const clean = after.map((l) => ({ ...l, label: l.label.trim() })).filter((l) => l.id || l.label);
  if (f.type !== "status") {
    const same = JSON.stringify(before.map((l) => [l.id, l.label, l.colour, l.archived])) === JSON.stringify(clean.map((l) => [l.id, l.label, l.colour, l.archived]));
    if (same) return [];
    return [{ op: "update_field", objectType: defs.key, key: f.key, set: { choices: clean.map((l) => ({ ...(l.id ? { id: l.id } : {}), label: l.label, colour: l.colour, ...(l.archived ? { archived: true } : {}) })) } }];
  }
  const ops: Op[] = [];
  const taken = before.map((s) => s.key!);
  clean.forEach((l, position) => {
    const b = l.id ? before.find((x) => x.id === l.id) : undefined;
    if (!b) {
      const key = fieldKey(l.label, taken);
      taken.push(key);
      ops.push({ op: "create_stage", objectType: defs.key, field: f.key, key, label: l.label, colour: l.colour, category: l.category ?? "open", position });
      return;
    }
    const set: Record<string, unknown> = {};
    if (l.label && l.label !== b.label) set.label = l.label;
    if (l.colour !== b.colour) set.colour = l.colour;
    if (l.category && l.category !== b.category) set.category = l.category;
    if ((defs.stages.get(f.id)?.find((s) => s.id === b.id)?.position ?? -1) !== position) set.position = position;
    if (Object.keys(set).length) ops.push({ op: "update_stage", objectType: defs.key, field: f.key, key: b.key, set });
    if (b.archived !== l.archived) ops.push({ op: l.archived ? "archive_stage" : "restore_stage", objectType: defs.key, field: f.key, key: b.key });
  });
  return ops;
}

export function nextColour(labels: readonly Label[]): string {
  const used = new Set(labels.filter((l) => !l.archived).map((l) => l.colour));
  return CHIP_COLOURS.find((c) => c !== "grey" && !used.has(c)) ?? CHIP_COLOURS[(labels.length % (CHIP_COLOURS.length - 1)) + 1]!;
}

export function moveColumn(columns: readonly string[], key: string, index: number): string[] {
  const rest = columns.filter((k) => k !== key);
  const at = Math.max(0, Math.min(rest.length, index));
  return [...rest.slice(0, at), key, ...rest.slice(at)];
}

/** At the end when `after` isn't given. */
export function insertColumn(columns: readonly string[], key: string, after?: string | null): string[] {
  const rest = columns.filter((k) => k !== key);
  const i = after ? rest.indexOf(after) : -1;
  return i < 0 ? [...rest, key] : [...rest.slice(0, i + 1), key, ...rest.slice(i + 1)];
}

/** In the picker's order. */
export const convertTargets = (f: FieldDef): string[] => [...convertsTo(f.type)];

/** Px by kind: fixed, so wide boards can scroll and virtualise. */
export function defaultWidth(key: string, f: FieldDef | null): number {
  if (key === "title") return 320;
  if (key === "number") return 76;
  if (key === "created_at" || key === "updated_at") return 150;
  switch (f?.type) {
    case "checkbox": case "rating": return 110;
    case "status": return 150;
    case "date": case "number": case "currency": case "percent": case "duration": return 130;
    case "long_text": case "people": case "tags": case "multi_select": case "link": return 210;
    default: return 160;
  }
}

/**
 * `next` is the view's columns after `key` moved. Unless it already sits between its new neighbours in the
 * type's order, `key` goes just before the next field the view shows after it. Hidden fields keep their
 * places. Only positions that change, numbered 1..n over the live fields.
 */
export function typeOrderOps(defs: ObjectTypeDef, next: readonly string[], key: string): Op[] {
  const live = defs.fields.filter((f) => !f.archivedAt).sort((a, b) => a.position - b.position);
  if (!live.some((f) => f.key === key)) return [];
  const order = live.map((f) => f.key).filter((k) => k !== key);
  const at = next.indexOf(key);
  if (at < 0) return [];
  const after = next.slice(at + 1).find((k) => order.includes(k));
  const before = [...next.slice(0, at)].reverse().find((k) => order.includes(k));
  // Already between its neighbours: nothing moves.
  const cur = live.map((f) => f.key), here = cur.indexOf(key);
  if ((before === undefined || cur.indexOf(before) < here) && (after === undefined || cur.indexOf(after) > here)) return [];
  const i = after !== undefined ? order.indexOf(after) : before !== undefined ? order.indexOf(before) + 1 : -1;
  if (i < 0) return [];
  order.splice(i, 0, key);
  return order.flatMap((k, n) => (live.find((f) => f.key === k)!.position === n + 1 ? [] : [{ op: "update_field", objectType: defs.key, key: k, set: { position: n + 1 } }]));
}
