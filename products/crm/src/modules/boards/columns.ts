import type { Hue, Tone } from "@/common/tones";
import { humanizeOption } from "@/modules/leads/constants";
import type { CustomField } from "@/modules/custom-fields/values";

/**
 * A board on any list (runtime configurability; Corwin, Twenty has a
 * kanban on any object, grouped by any picklist): Leads, Contacts and Companies
 * split into columns by one single-choice field. This file is the pure half,
 * client-safe: which lists have a board, what a field offers, and the columns
 * a set of counts makes. `service.ts` loads the fields and counts the rows.
 */

export const BOARD_LISTS = ["leads", "contacts", "companies"] as const;
export type BoardList = (typeof BOARD_LISTS)[number];
export const isBoardList = (value: unknown): value is BoardList =>
  typeof value === "string" && (BOARD_LISTS as readonly string[]).includes(value);

/** The column of the records with no value, and the key a drop there sends: clear it. */
export const EMPTY = "";

export interface BoardOption {
  /** What records hold, and what a drop on its column writes. */
  value: string;
  label: string;
  tone: Tone | Hue | null;
  /** Off the list (an archived option, a disabled owner, a stage worked elsewhere): a column only while records hold it. */
  onlyWhenHeld?: boolean;
  /** A card may be dropped here. Off for an archived option and a stage the board cannot move a lead into. */
  droppable: boolean;
}

export interface BoardField {
  /** The field's key as `list_fields` names it, and the URL's `group`. */
  key: string;
  label: string;
  /** In the list's order: the picklist's, the stage ladder's, owners A to Z. */
  options: BoardOption[];
  /** The records with no value can be dropped back to Empty, clearing it. */
  clearable: boolean;
  /** What the Empty column is called. */
  emptyLabel: string;
  /**
   * The lead stage ladder, on the status board only: a card moves only from a
   * stage on it, and a move to an earlier one asks "Was the earlier move a
   * mistake?" as the stage bar does.
   */
  ladder?: readonly string[];
  /** An admin's own field: a saved view may name it `cf.<key>` too. */
  custom?: boolean;
}

/** The admin's own fields a board groups by: the single-choice ones, a dropdown or a yes/no. */
export const groupable = (f: Pick<CustomField, "type" | "archived">) => !f.archived && (f.type === "select" || f.type === "checkbox");

/** A dropdown or yes/no field as a board's grouping: its options in their order (Yes, No), an archived one only while held. */
export function customBoardField(f: CustomField): BoardField {
  return {
    key: f.key,
    label: f.label,
    options:
      f.type === "checkbox"
        ? [
            { value: "true", label: "Yes", tone: null, droppable: true },
            { value: "false", label: "No", tone: null, droppable: true },
          ]
        : f.options.map((o) => ({ value: o.value, label: o.label, tone: o.tone ?? null, onlyWhenHeld: !!o.archived, droppable: !o.archived })),
    clearable: true,
    emptyLabel: "Empty",
    custom: true,
  };
}

export interface BoardColumn {
  /** The value, or `EMPTY`. */
  key: string;
  label: string;
  tone: Tone | Hue | null;
  count: number;
  droppable: boolean;
}

/**
 * The board's columns for `counts` (records per value, `EMPTY` for none): the
 * field's options in order, an option off the list only while records hold
 * it, then any value records hold that is no option at all (typed by an
 * import, say), then Empty, last, while records have no value or a drop may
 * clear one. A column with nothing in it is still drawn, so a card can be
 * dropped there.
 */
export function boardColumns(field: BoardField, counts: Readonly<Record<string, number>>): BoardColumn[] {
  const known = new Set(field.options.map((o) => o.value));
  const columns: BoardColumn[] = field.options
    .filter((o) => !o.onlyWhenHeld || (counts[o.value] ?? 0) > 0)
    .map((o) => ({ key: o.value, label: o.label, tone: o.tone, count: counts[o.value] ?? 0, droppable: o.droppable }));
  for (const [value, count] of Object.entries(counts)) {
    if (value === EMPTY || known.has(value) || count <= 0) continue;
    columns.push({ key: value, label: humanizeOption(value), tone: null, count, droppable: false });
  }
  const empty = counts[EMPTY] ?? 0;
  if (empty > 0 || field.clearable) {
    columns.push({ key: EMPTY, label: field.emptyLabel, tone: null, count: empty, droppable: field.clearable });
  }
  return columns;
}
