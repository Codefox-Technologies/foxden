import type { Hue, Tone } from "@/common/tones";
import { humanizeOption } from "@/modules/leads/constants";
import type { CustomField } from "@/modules/custom-fields/values";

/** Client-safe: `service.ts` loads the fields and counts the rows. */

export const BOARD_LISTS = ["leads", "contacts", "companies"] as const;
export type BoardList = (typeof BOARD_LISTS)[number];
export const isBoardList = (value: unknown): value is BoardList =>
  typeof value === "string" && (BOARD_LISTS as readonly string[]).includes(value);

/** The column of the records with no value, and the key a drop there sends: clear it. */
export const EMPTY = "";

export interface BoardOption {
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
  options: BoardOption[];
  /** The records with no value can be dropped back to Empty, clearing it. */
  clearable: boolean;
  emptyLabel: string;
  /**
   * On the status board only: a card moves only from a stage on it, and a move to an earlier one asks "Was
   * the earlier move a mistake?" as the stage bar does.
   */
  ladder?: readonly string[];
  /** An admin's own field: a saved view may name it `cf.<key>` too. */
  custom?: boolean;
}

export const groupable = (f: Pick<CustomField, "type" | "archived">) => !f.archived && (f.type === "select" || f.type === "checkbox");

/** Its options in their order (Yes, No), an archived one only while held. */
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
 * An option off the list is a column only while records hold it, and so is a value that is no option at
 * all (typed by an import, say). Empty comes last, while records have no value or a drop may clear one. A
 * column with nothing in it is still drawn, so a card can be dropped there.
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
