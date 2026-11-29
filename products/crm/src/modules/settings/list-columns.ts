import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { users } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { activeCustomFields } from "@/modules/custom-fields/service";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { CUSTOM_PREFIX, MAX_WIDTH, MIN_WIDTH, clampWidth, serializeColumnChoice, type ColumnChoice } from "./column-choice";
import { columnsOf, hideable, LIST_NAMES, type ListName } from "./columns";
import { SettingsError } from "./registry";

/**
 * Each person's own list columns, on their row rather than in one browser's
 * cookie (Corwin: every configuration has an MCP way): the list's
 * Options menu and column headers write it, `set_list_columns` writes the same
 * thing, and `describe_configuration` reads it. The team's word still wins on
 * screen (column-choice.ts).
 */
type ListColumns = Partial<Record<ListName, ColumnChoice>>;

/** The record type behind a list whose admin fields can be columns. */
const LIST_ENTITY: Partial<Record<ListName, CustomEntity>> = { leads: "lead", contacts: "contact", companies: "company", deals: "deal", partners: "partner", partnerLeads: "partner_lead" };

function readListColumns(raw: unknown): ListColumns {
  if (!raw || typeof raw !== "object") return {};
  const out: ListColumns = {};
  for (const list of LIST_NAMES) {
    const choice = (raw as Record<string, unknown>)[list] as { order?: unknown; off?: unknown; widths?: unknown } | undefined;
    if (!choice || typeof choice !== "object") continue;
    const keys = (v: unknown) => (Array.isArray(v) ? v.filter((k): k is string => typeof k === "string") : []);
    const widths = Object.fromEntries(
      Object.entries(choice.widths && typeof choice.widths === "object" ? choice.widths : {}).flatMap(([k, px]) =>
        typeof px === "number" && Number.isFinite(px) ? [[k, clampWidth(px)]] : [],
      ),
    );
    out[list] = { order: keys(choice.order), off: keys(choice.off), ...(Object.keys(widths).length ? { widths } : {}) };
  }
  return out;
}

/** Every list the person has chosen columns for. */
export async function listColumnsFor(db: DbOrTx, userId: string): Promise<ListColumns> {
  const [row] = await db.select({ columns: users.listColumns }).from(users).where(eq(users.id, userId)).limit(1);
  return readListColumns(row?.columns);
}

/** One list's choice as the page's `columnSetup` reads it, or undefined when the person has none saved. */
export async function savedColumnChoice(db: DbOrTx, userId: string, list: ListName): Promise<string | undefined> {
  const choice = (await listColumnsFor(db, userId))[list];
  return choice ? serializeColumnChoice(choice) : undefined;
}

type ListColumnsInput = { list: string; order?: unknown; off?: unknown; widths?: unknown; reset?: boolean };

/**
 * Save the caller's own columns on one list. `order` and `off` each replace
 * that half, as column keys (an admin's own field as `cf.<key>`); `widths`
 * replaces the dragged widths, `{ key: px }`, an empty object back to the
 * list's own (Corwin: a column resized from its header's edge); `reset`
 * goes back to the list's own. A key the list does not have, or the column
 * that links to the record, is refused with the list's keys. Only theirs, so
 * no role check. One `list.columns_set` audit row. Returns the list's choice,
 * null after a reset.
 */
export async function setListColumns(db: DbOrTx, viewer: { id: string }, input: ListColumnsInput): Promise<ColumnChoice | null> {
  const list = input.list as ListName;
  if (!LIST_NAMES.includes(list)) throw new SettingsError(`“${input.list}” is not a list with columns: send one of ${LIST_NAMES.join(", ")}.`);
  const entity = LIST_ENTITY[list];
  const known = [
    ...columnsOf(list).filter(hideable),
    ...(entity ? (await activeCustomFields(db, entity)).map((f) => `${CUSTOM_PREFIX}${f.key}`) : []),
  ];
  const keys = (raw: unknown, half: string): string[] => {
    if (!Array.isArray(raw) || raw.some((k) => typeof k !== "string")) throw new SettingsError(`${half} is a list of column keys.`);
    const wrong = raw.filter((k) => !known.includes(k));
    if (wrong.length) throw new SettingsError(`${wrong.join(", ")} is not a column you can move or hide on ${list}: send some of ${known.join(", ")}.`);
    return [...new Set(raw as string[])];
  };
  const widths = (raw: unknown): Record<string, number> => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SettingsError("widths is an object of column key to pixels, e.g. { \"location\": 180 }.");
    const entries = Object.entries(raw);
    keys(entries.map(([k]) => k), "widths");
    const bad = entries.filter(([, px]) => typeof px !== "number" || !Number.isFinite(px) || px < MIN_WIDTH || px > MAX_WIDTH);
    if (bad.length) throw new SettingsError(`A width is between ${MIN_WIDTH} and ${MAX_WIDTH} pixels: ${bad.map(([k]) => k).join(", ")} is not.`);
    return Object.fromEntries(entries.map(([k, px]) => [k, clampWidth(px as number)]));
  };
  const all = await listColumnsFor(db, viewer.id);
  const before = all[list] ?? null;
  const w = input.reset || input.widths === undefined ? (before?.widths ?? {}) : widths(input.widths);
  const after: ColumnChoice | null = input.reset
    ? null
    : {
        order: input.order === undefined ? (before?.order ?? []) : keys(input.order, "order"),
        off: input.off === undefined ? (before?.off ?? []) : keys(input.off, "off"),
        ...(Object.keys(w).length ? { widths: w } : {}),
      };
  const { [list]: _drop, ...rest } = all;
  const next = after ? { ...rest, [list]: after } : rest;
  await db.update(users).set({ listColumns: Object.keys(next).length ? next : null }).where(eq(users.id, viewer.id));
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "list.columns_set",
    entityType: "user",
    entityId: viewer.id,
    before: { list, columns: before },
    after: { list, columns: after },
  });
  return after;
}
