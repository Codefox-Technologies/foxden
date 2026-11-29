/**
 * Which columns a list page shows.
 *
 * The other half of "what to show". The module gates decide whether a *page*
 * exists; this decides what a page a client does use puts in front of them.
 * Every list in this app was designed around how Codefox sells — a South
 * African reseller has no use for a Lead source column when every lead comes in
 * by tender, and "Last touch" on a book worked by branch is a column of
 * dashes.
 *
 * Deliberately NOT here, each for its own reason:
 *
 * - **The CSV exports.** They look like the same columns and are not: the
 *   partners export's headers are pinned to the partners *import* so the round
 *   trip works (`modules/partners/export.ts`), and the leads export already
 *   carries fields the table has never shown. Hiding a column on screen is a
 *   decluttering preference; dropping it from an export is data loss in a file
 *   somebody opens a year later.
 * - **The portal.** Different audience on a different session. What a referral
 *   partner sees is governed by the portal settings, which are a permission
 *   rather than a preference.
 * - **The deals board.** Its cards are its own (Card fields, Corwin);
 *   the Opportunities *table* is here (`deals`), so its headers
 *   move, resize and hide as every other list's do.
 * - **Settings' own tables.** Admin tooling. An operator hiding a column from
 *   the audit log is hiding it from themselves.
 */

import { renameRecords, type RecordNouns } from "@/modules/leads/noun";

/**
 * Every list an instance may trim, in the order the page renders them.
 *
 * This list is the contract `columns.test.ts` holds each page to: the `col`
 * props in a page's `<thead>` and in its row must be exactly this, in this
 * order, and its card view must guard every one of them too. The order is
 * what stops a header and its cells drifting apart — the one real hazard in
 * hiding a column, because nothing about `<th>`/`<td>` pairing is visible to
 * the compiler.
 */
export const LIST_COLUMNS = {
  leads: {
    name: "Name",
    jobTitle: "Job title",
    company: "Company",
    leadSource: "Lead source",
    source: "Channel",
    status: "Status",
    location: "Region",
    owner: "Owner",
    createdAt: "Received",
    lastContacted: "Last touch",
  },
  contacts: {
    name: "Name",
    company: "Company",
    location: "Region",
    emailPhone: "Email / phone",
    source: "Channel",
    deals: "Open deals",
    owner: "Owner",
    createdAt: "Added",
  },
  companies: {
    name: "Company",
    website: "Website",
    contacts: "People",
    openDeals: "Open deals",
    location: "Region",
    createdAt: "Added",
  },
  partners: {
    name: "Name",
    company: "Company",
    location: "Region",
    status: "Status",
    commission: "Agreed share",
    introduced: "Introduced",
    pipeline: "Open pipeline",
    won: "Won",
    netPaid: "Net paid",
    portal: "Portal",
    owner: "Owner",
    createdAt: "Since",
  },
  // The Opportunities table (Corwin: "every list"). `name` is the opportunity and its company.
  deals: {
    name: "Opportunity",
    stage: "Stage",
    value: "Value",
    expectedClose: "Expected close",
    owner: "Owner",
    lastActivity: "Last activity",
  },
  partnerLeads: {
    name: "Name",
    company: "Company",
    location: "Region",
    kind: "Kind",
    status: "Stage",
    owner: "Owner",
    lastTouch: "Last touch",
    nextStep: "Next step",
    createdAt: "Added",
  },
} as const satisfies Record<string, Record<string, string>>;

export type ListName = keyof typeof LIST_COLUMNS;

export const LIST_NAMES = Object.keys(LIST_COLUMNS) as ListName[];

/** A list's columns in render order — object key order, which is the JSX order. */
export function columnsOf(list: ListName): string[] {
  return Object.keys(LIST_COLUMNS[list]);
}

/** What the settings screen calls a column. */
export function columnLabel(list: ListName, column: string): string {
  return (LIST_COLUMNS[list] as Record<string, string>)[column] ?? column;
}

/**
 * A list's column names in the workspace's words for its records, for its
 * Fields menu: the headings already read the renamed catalogue ("Enquiry
 * source"), and the menu beside them said "Lead source" (smoke test).
 */
export function columnLabels(list: ListName, nouns: RecordNouns): Record<string, string> {
  return Object.fromEntries(columnsOf(list).map((key) => [key, renameRecords(columnLabel(list, key), nouns)]));
}

/**
 * The column carrying the link to the record. Hiding it would leave a row
 * nobody can open, so it is refused rather than offered and regretted.
 */
const REQUIRED = "name";

/** Whether `column` may be switched off at all. */
export function hideable(column: string): boolean {
  return column !== REQUIRED;
}

/**
 * A stored entry is `"<list>.<column>"` — flat, so it serialises into the one
 * text column `app_settings` gives us without a nested format to hand-edit
 * wrongly.
 */
export function parseHiddenColumns(raw: unknown, refuse: (message: string) => never): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const entries: string[] = [];
  for (const part of parts) {
    const entry = part.trim();
    if (!entry) continue;
    const dot = entry.indexOf(".");
    const list = entry.slice(0, dot);
    const column = entry.slice(dot + 1);
    if (dot < 0 || !(list in LIST_COLUMNS)) {
      refuse(`“${entry}” does not name a list; use one of: ${LIST_NAMES.join(", ")}.`);
    }
    const columns = columnsOf(list as ListName);
    if (!columns.includes(column)) {
      refuse(`“${column}” is not a column of ${list}; it has: ${columns.join(", ")}.`);
    }
    if (!hideable(column)) {
      refuse(`${list}.${column} is the column that links to the record, so it cannot be hidden.`);
    }
    if (!entries.includes(entry)) entries.push(entry);
  }
  return entries;
}

/**
 * `shows("jobTitle")` for one list — the shape a page wants, because it asks
 * the same question once per header cell and once per body cell.
 */
export function columnsShown(hidden: readonly string[], list: ListName): (column: string) => boolean {
  const prefix = `${list}.`;
  const off = new Set(hidden.filter((h) => h.startsWith(prefix)).map((h) => h.slice(prefix.length)));
  return (column) => !off.has(column);
}

/**
 * What the settings grid's checkboxes mean, as a pure function.
 *
 * `drawn` is the set of lists the form actually rendered, and it is not always
 * all five: a list belonging to a switched-off module has no fieldset, because
 * there is nothing to configure about a page that does not answer. A list that
 * was not drawn keeps whatever was stored for it — reading its absence as
 * "every box unticked" would hide every column of both partner lists the first
 * time an instance with partners off saved this form, and nobody would notice
 * until the day the module came back on and the lists came back one column
 * wide.
 *
 * `visible` is what was ticked, because that is what a person ticking boxes
 * means; the setting stores the opposite, so that an instance which has never
 * opened the page has an empty row, and so a column added to a list later is
 * visible by default rather than retroactively hidden everywhere.
 */
export function hiddenAfterSave(
  stored: readonly string[],
  drawn: ReadonlySet<string>,
  visible: ReadonlySet<string>,
): string[] {
  const hidden = stored.filter((entry) => !drawn.has(entry.slice(0, entry.indexOf("."))));
  for (const list of LIST_NAMES) {
    if (!drawn.has(list)) continue;
    for (const column of columnsOf(list).filter(hideable)) {
      const entry = `${list}.${column}`;
      if (!visible.has(entry)) hidden.push(entry);
    }
  }
  return hidden;
}
