/**
 * Imports nothing: server and client both ask it. Hiding is display only: stored values stay, and MCP
 * reads and writes them as before.
 */
export function fieldShown(hidden: readonly string[], object: string, key: string): boolean {
  return !hidden.includes(`${object}.${key}`);
}

// The list column each hideable field also is. The leads list's job title is its person's.
const FIELD_COLUMNS: Readonly<Record<string, string>> = {
  "lead.leadSource": "leads.leadSource",
  "lead.location": "leads.location",
  "contact.jobTitle": "leads.jobTitle",
  "contact.location": "contacts.location",
  "company.location": "companies.location",
};

export function hiddenColumnsWithFields(columns: readonly string[], fields: readonly string[]): string[] {
  return [...columns, ...fields.flatMap((field) => FIELD_COLUMNS[field] ?? [])];
}

export function fieldOfColumn(list: string, column: string): string | undefined {
  return Object.keys(FIELD_COLUMNS).find((field) => FIELD_COLUMNS[field] === `${list}.${column}`);
}
