/**
 * What a list page shows on screen. Deliberately not the CSV exports: hiding a column is a preference,
 * dropping it from a file is data loss, and the partners export must match its import. Nor the portal,
 * whose settings are a permission.
 */

import { renameRecords, type RecordNouns } from "@/modules/leads/noun";

/**
 * In the order the page renders them. Each page's `col` props, in its `<thead>`, its rows and its card
 * view, must be exactly this, in this order, or a header and its cells drift apart.
 */
const LIST_COLUMNS = {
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
  // `name` is the opportunity and its company.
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

/** Object key order, which is the JSX order. */
export function columnsOf(list: ListName): string[] {
  return Object.keys(LIST_COLUMNS[list]);
}

export function columnLabel(list: ListName, column: string): string {
  return (LIST_COLUMNS[list] as Record<string, string>)[column] ?? column;
}

/** In the workspace's words for its records, as the headings read. */
export function columnLabels(list: ListName, nouns: RecordNouns): Record<string, string> {
  return Object.fromEntries(columnsOf(list).map((key) => [key, renameRecords(columnLabel(list, key), nouns)]));
}

/** This column carries the link to the record: hiding it would leave a row nobody can open. */
const REQUIRED = "name";

export function hideable(column: string): boolean {
  return column !== REQUIRED;
}

/** `"<list>.<column>"`, flat, so it fits the one text column `app_settings` has. */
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

export function columnsShown(hidden: readonly string[], list: ListName): (column: string) => boolean {
  const prefix = `${list}.`;
  const off = new Set(hidden.filter((h) => h.startsWith(prefix)).map((h) => h.slice(prefix.length)));
  return (column) => !off.has(column);
}

/**
 * `drawn` is the lists the form actually rendered. A list that was not drawn (its module is off) keeps
 * what was stored, or its absence would read as every box unticked and hide every column. `visible` is
 * what was ticked; the setting stores the opposite, so a column added later is visible by default.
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
