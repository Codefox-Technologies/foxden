import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companies, contacts, leads } from "@/db/schema";
import { listUsers } from "@/modules/auth/service";
import { companyGroupCounts } from "@/modules/companies/repository";
import { contactGroupCounts } from "@/modules/contacts/repository";
import { activeCustomFields } from "@/modules/custom-fields/service";
import type { CustomEntity } from "@/modules/custom-fields/values";
import { OBJECTS } from "@/modules/data-model/catalog";
import { COMPANY_SIZE_LABELS, LEAD_SOURCE_LABELS, humanizeOption, type PicklistName } from "@/modules/leads/constants";
import { renameLead } from "@/modules/leads/noun";
import { leadGroupCounts, leadSourceKey, type ListLeadsFilters } from "@/modules/leads/repository";
import { ladderOf, type LeadStageRole } from "@/modules/leads/stage-roles";
import { leadStages } from "@/modules/settings/option-lists";
import { picklistLooks } from "@/modules/settings/picklists";
import { getSettings } from "@/modules/settings/registry";
import { EMPTY, boardColumns, customBoardField, groupable, type BoardColumn, type BoardField, type BoardList, type BoardOption } from "./columns";

/**
 * The board on Leads, Contacts and Companies (Corwin): which fields a
 * list groups by, with their options as the rest of Fennec shows them, and the
 * expression a group is counted and ranked on. The lists read their rows
 * through their own repositories (`group` on each list's filters), so every
 * filter and search on screen applies to the board; `count_by_field` reads the
 * counts here.
 */

const ENTITY: Record<BoardList, CustomEntity> = { leads: "lead", contacts: "contact", companies: "company" };
const TABLE = { leads, contacts, companies } as const;

/** The columns drawn even when empty. A booked meeting is worked on Opportunities; the rest are reached from the lead's page. */
const LEAD_SHOWN: ReadonlySet<LeadStageRole> = new Set(["start", "attempted", "reached"]);

/** The built-in fields each list groups by, as the field catalogue keys them. */
const BUILTIN: Record<BoardList, readonly string[]> = {
  leads: ["status", "leadSource", "companySize", "ownerId"],
  contacts: ["leadSource", "companySize"],
  companies: ["companySize", "accountOwnerId"],
};
const PICKLIST: Record<string, PicklistName> = { leadSource: "lead_source", companySize: "company_size" };

/** The fields `list` groups by, with their options: the built-in ones, then an admin's yes/no and dropdown fields. */
export async function boardFields(db: DbOrTx, list: BoardList): Promise<BoardField[]> {
  const [settings, looks, users, custom, stages] = await Promise.all([
    getSettings(db),
    picklistLooks(db),
    listUsers(db),
    activeCustomFields(db, ENTITY[list]),
    list === "leads" ? leadStages(db) : [],
  ]);
  const catalogue = OBJECTS[ENTITY[list]].fields;
  const picklist = (name: PicklistName): BoardOption[] => {
    const active = name === "lead_source" ? settings.leadSources : settings.companySizes;
    const shipped = name === "lead_source" ? LEAD_SOURCE_LABELS : COMPANY_SIZE_LABELS;
    const option = (value: string, archived: boolean): BoardOption => ({
      value,
      label: looks[name][value]?.label ?? shipped.get(value) ?? humanizeOption(value),
      tone: looks[name][value]?.tone ?? null,
      onlyWhenHeld: archived,
      droppable: !archived,
    });
    // A dressed value that is no longer on the list is an archived one.
    const archived = Object.keys(looks[name]).filter((v) => !active.includes(v));
    return [...active.map((v) => option(v, false)), ...archived.map((v) => option(v, true))];
  };
  const owners = [...users]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => ({ value: u.id, label: u.name, tone: null, onlyWhenHeld: !!u.disabledAt, droppable: !u.disabledAt }));

  const builtin = BUILTIN[list].map((key): BoardField => {
    const label = renameLead(catalogue.find((f) => f.key === key)?.label ?? key, settings.leadNoun);
    if (key === "status") {
      // The lead stage list's order and words. A card drops into the
      // ladder but the meeting-held stage, which asks the day it happened on
      // the lead's page; an archived stage is a column only while a lead holds it.
      const ladder = ladderOf(stages);
      return {
        key,
        label,
        options: stages.map((s) => ({
          value: s.key,
          label: s.label,
          tone: null,
          // An admin's own stage shows like the first ones while it is on the outreach side.
          onlyWhenHeld: !s.active || (s.role ? !LEAD_SHOWN.has(s.role) : s.pipeline),
          droppable: s.active && ladder.includes(s.key) && s.role !== "meeting_held",
        })),
        clearable: false,
        emptyLabel: "Empty",
        ladder,
      };
    }
    if (key === "ownerId" || key === "accountOwnerId") return { key, label, options: owners, clearable: true, emptyLabel: "Unassigned" };
    // A company's size is not cleared from its page (Edit leaves a blank as it was), so not from the board either.
    return { key, label, options: picklist(PICKLIST[key]!), clearable: !(list === "companies" && key === "companySize"), emptyLabel: "Empty" };
  });

  const own = custom.filter(groupable).map(customBoardField);
  return [...builtin, ...own];
}

/**
 * What a record's group is, as text: a picklist by its slug (however it was
 * typed, the rule `leadSourceKey` holds a report to), an owner by id, a custom
 * value as stored. NULL is the Empty column. The custom key is a bound
 * parameter, so the counts group by position rather than by expression.
 */
export function boardGroupKey(list: BoardList, key: string): SQL {
  const table = TABLE[list];
  if (key === "status") return sql`${leads.status}::text`;
  if (key === "leadSource") return leadSourceKey(list === "leads" ? leads.leadSource : contacts.leadSource);
  if (key === "companySize") return leadSourceKey(table.companySize);
  if (key === "ownerId") return sql`${leads.ownerId}`;
  if (key === "accountOwnerId") return sql`${companies.accountOwnerId}`;
  return sql`(${table.customFields} ->> ${key})`;
}

/** Folds a grouped count's rows into `{ value: count }`, no value under `EMPTY`. */
export function countsOf(rows: readonly { key: string | null; n: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.key ?? EMPTY] = (out[r.key ?? EMPTY] ?? 0) + r.n;
  return out;
}

/** Cards a column loads at first, and the most `?cards=` asks for: the rest stay counted. */
const BOARD_CAP = 48;
const MAX_CAP = 480;

/**
 * What a list page needs for its board: the fields the Group by menu offers,
 * the one in the URL's `group` (else the list's first), its group expression,
 * and how many cards each column loads (`?cards=`, raised by Show more).
 */
export async function boardSetup(db: DbOrTx, list: BoardList, group: string | undefined, cards: string | undefined) {
  const fields = await boardFields(db, list);
  // A saved view may name an admin's field `cf.<key>`, as the Opportunities board does.
  const field = fields.find((f) => f.key === group || (f.custom && `cf.${f.key}` === group)) ?? fields[0]!;
  const cap = Math.min(MAX_CAP, Math.max(BOARD_CAP, Math.floor(Number(cards)) || BOARD_CAP));
  return { fields, field, key: boardGroupKey(list, field.key), cap };
}

/** A refusal written for whoever asked: the page never sends one, `count_by_field` passes it through (mcp/errors.ts). */
export class BoardError extends Error {}

interface CountByFieldInput {
  list: BoardList;
  /** A key from `boardFields`; omit for the list's first. */
  field?: string;
  query?: string;
  region?: string;
  /** Leads only. */
  ownerId?: string;
  status?: ListLeadsFilters["status"];
  leadSource?: string;
}

/**
 * How many records each value of one field holds, as the list's board heads
 * its columns: in the field's order, an archived option only while held, then
 * Empty. Contacts are the converted people the Contacts list shows; leads are
 * the bucket under the same filters as the Leads list.
 */
export async function countByField(db: DbOrTx, input: CountByFieldInput) {
  const fields = await boardFields(db, input.list);
  const field = input.field === undefined ? fields[0] : fields.find((f) => f.key === input.field);
  if (!field) throw new BoardError(`${input.list} do not group by “${input.field}”: send one of ${fields.map((f) => f.key).join(", ")}.`);
  const key = boardGroupKey(input.list, field.key);
  const rows =
    input.list === "leads"
      ? await leadGroupCounts(
          db,
          {
            query: input.query,
            region: input.region,
            ownerId: input.ownerId,
            status: input.status,
            leadSource: input.leadSource,
            bucket: !input.status,
          },
          key,
        )
      : input.list === "contacts"
        ? await contactGroupCounts(db, { query: input.query, region: input.region, converted: true }, key)
        : await companyGroupCounts(db, { query: input.query, region: input.region }, key);
  const columns: BoardColumn[] = boardColumns(field, countsOf(rows));
  return {
    list: input.list,
    field: { key: field.key, label: field.label },
    total: columns.reduce((sum, c) => sum + c.count, 0),
    groups: columns.map((c) => ({ value: c.key === EMPTY ? null : c.key, label: c.label, count: c.count })),
  };
}
