/**
 * Built-in fields an admin switched off (Corwin: "hide the built-in
 * fields a business does not use"). The `hidden_fields` setting stores
 * `"<object>.<key>"` pairs on the catalogue's keys; this file answers "is it
 * shown" for the record pages, the lists and the forms, server and client
 * alike, so it imports nothing. Hiding is display only: the stored values stay,
 * and MCP reads and writes them as before (the same contract as `pages_off`).
 */
export function fieldShown(hidden: readonly string[], object: string, key: string): boolean {
  return !hidden.includes(`${object}.${key}`);
}

// The list column (`hidden_columns`' "<list>.<column>") each hideable field
// also is. The leads list's job title is its person's.
const FIELD_COLUMNS: Readonly<Record<string, string>> = {
  "lead.leadSource": "leads.leadSource",
  "lead.location": "leads.location",
  "contact.jobTitle": "leads.jobTitle",
  "contact.location": "contacts.location",
  "company.location": "companies.location",
};

/** The columns a list hides: its own setting's, plus each hidden field's. */
export function hiddenColumnsWithFields(columns: readonly string[], fields: readonly string[]): string[] {
  return [...columns, ...fields.flatMap((field) => FIELD_COLUMNS[field] ?? [])];
}

/** The hideable field a list column shows, as `hidden_fields` names it ("lead.leadSource"), if it is one. */
export function fieldOfColumn(list: string, column: string): string | undefined {
  return Object.keys(FIELD_COLUMNS).find((field) => FIELD_COLUMNS[field] === `${list}.${column}`);
}
