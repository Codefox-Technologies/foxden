import { fieldKey } from "./keys";
import { VIEW_ATTR_COLUMNS } from "@/lib/core/views/types";

/** It only composes; proposeChanges / applyNow validate every operation. */

/** Calculated ones have their own builder. */
export const COLUMN_KINDS: Array<[string, string]> = [
  ["text", "Text"], ["long_text", "Long text"], ["status", "Status"], ["select", "Dropdown"], ["multi_select", "Multi-select"], ["tags", "Tags"],
  ["person", "Person"], ["people", "People"], ["team", "Team"], ["date", "Date"], ["datetime", "Date and time"], ["date_range", "Timeline (date range)"],
  ["number", "Number"], ["currency", "Money"], ["percent", "Percent"], ["duration", "Duration"], ["rating", "Rating"], ["checkbox", "Checkbox"],
  ["email", "Email"], ["phone", "Phone"], ["url", "Link (URL)"], ["location", "Location"], ["file", "Files"], ["signature", "Signature"],
  ["time", "Time of day"], ["world_clock", "World clock"], ["colour", "Colour"], ["country", "Country"], ["vote", "Vote"],
  ["link", "Connect (another board's records)"], ["dependency", "Dependency"], ["time_tracking", "Time tracking"], ["button", "Button"],
];
const KIND_LABEL = new Map<string, string>([...COLUMN_KINDS, ["changed_by", "Updated by selected columns"], ["progress", "Progress"], ["formula", "Formula"], ["lookup", "Lookup"], ["rollup", "Rollup"], ["ai", "AI column"],
  ["ai:summarise", "Summarise"], ["ai:classify", "Categorise"], ["ai:extract", "Extract"], ["ai:suggest_assignee", "Suggest an owner"]]);
export const kindLabel = (type: string) => KIND_LABEL.get(type) ?? type;

export const DEFAULT_STAGES: Array<{ key: string; label: string; category: "open" | "done"; colour: string }> = [
  { key: "todo", label: "To do", category: "open", colour: "grey" },
  { key: "working", label: "Working on it", category: "open", colour: "sky" },
  { key: "done", label: "Done", category: "done", colour: "moss" },
];

type Op = Record<string, unknown>;

/** Must match ops.ts: ^[A-Z][A-Z0-9]{0,7}$. */
export function numberPrefix(name: string): string {
  const letters = name.toUpperCase().normalize("NFKD").replace(/[^A-Z0-9]/g, "");
  const p = /^[A-Z]/.test(letters) ? letters.slice(0, 4) : `R${letters}`.slice(0, 4);
  return p || "REC";
}

/**
 * A new board on a new record type named after it, with a Status column
 * (To do / Working on it / Done), or on an existing type.
 */
/**
 * "Kitchen refits" is "Kitchen refit", "Deliveries" is "Delivery", else the name as it is ("Marketing").
 * Distinct per board, because record types are picked by name.
 */
export function singularNoun(name: string): string {
  const m = /^(.*?\s|)([A-Za-z]+)$/.exec(name.trim());
  if (!m) return name.trim();
  const [, head, w] = m as unknown as [string, string, string];
  const lower = w.toLowerCase();
  if (w.length < 4 || /(ss|us|is)$/.test(lower) || !lower.endsWith("s")) return name.trim();
  const one = /ies$/.test(lower) ? `${w.slice(0, -3)}y` : /(ches|shes|sses|xes|zes)$/.test(lower) ? w.slice(0, -2) : w.slice(0, -1);
  return `${head}${one}`;
}

/**
 * `starter` adds an Owner and a Due date, so the calendar, timeline and My Work have something to read.
 * The Owner is a plain person column: it grants nobody access (no `participant`).
 */
export function newBoardOps(input: { name: string; recordName: string; existingType: string | null; visibility: string; boardKeys: string[]; typeKeys: string[]; starter?: boolean }): Op[] {
  const name = input.name.trim();
  const boardKey = fieldKey(name, input.boardKeys);
  if (input.existingType) {
    return [{ op: "create_board", key: boardKey, name, objectType: input.existingType, visibility: input.visibility, editPreset: "edit_all" }];
  }
  const recordName = input.recordName.trim() || singularNoun(name);
  const typeKey = fieldKey(recordName, input.typeKeys);
  return [
    { op: "create_object_type", key: typeKey, name: recordName, numberPrefix: numberPrefix(recordName) },
    ...(input.starter ? [{ op: "create_field", objectType: typeKey, key: "owner", name: "Owner", type: "person" }] : []),
    { op: "create_field", objectType: typeKey, key: "status", name: "Status", type: "status" },
    ...DEFAULT_STAGES.map((s, i) => ({ op: "create_stage", objectType: typeKey, field: "status", key: s.key, label: s.label, category: s.category, colour: s.colour, position: i })),
    ...(input.starter ? [{ op: "create_field", objectType: typeKey, key: "due", name: "Due date", type: "date" }] : []),
    { op: "create_board", key: boardKey, name, objectType: typeKey, visibility: input.visibility, editPreset: "edit_all" },
  ];
}

const CHOICE_TYPES = ["select", "multi_select", "tags"];
const choiceList = (text: string) => [...new Set(text.split(/[\n,]/).map((x) => x.trim()).filter(Boolean))].map((label) => ({ label }));

/** The server parses it like any value: a dropdown by label. */
export const TEXT_DEFAULT_KINDS = ["text", "long_text", "email", "phone", "url", "number", "percent", "duration", "rating", "select", "date"];
/** No stored value, or a checkbox: false is a value. */
export const NEVER_REQUIRED = ["checkbox", "button", "time_tracking", "formula", "lookup", "rollup", "ai", "changed_by", "vote"];

export interface NewColumn { name: string; type: string; choices: string; currency: string; target: string; targetBoards?: string[] }

/** Its key is never one a view reads as a record attribute (the server refuses those). */
export function newColumnOps(objectType: string, taken: string[], c: NewColumn): Op[] {
  const key = fieldKey(c.name || kindLabel(c.type), [...taken, ...VIEW_ATTR_COLUMNS]);
  const field: Op = { op: "create_field", objectType, key, name: c.name.trim() || kindLabel(c.type), type: c.type };
  if (CHOICE_TYPES.includes(c.type)) field.options = { choices: choiceList(c.choices) };
  // The change set fills in the workspace's.
  if (c.type === "currency" && c.currency) field.options = { currency: c.currency.toUpperCase() };
  if (c.type === "link" && c.targetBoards) field.options = { targetBoards: c.targetBoards };
  else if (c.type === "link" || c.type === "dependency") field.options = { target: c.target || objectType };
  if (c.type !== "status") return [field];
  return [field, ...DEFAULT_STAGES.map((s, i) => ({ op: "create_stage", objectType, field: key, key: s.key, label: s.label, category: s.category, colour: s.colour, position: i }))];
}
