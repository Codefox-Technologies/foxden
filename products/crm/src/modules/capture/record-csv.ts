import { and, eq, isNull, sql } from "drizzle-orm";
import { businessDateString, parseBusinessInstant } from "@/common/business-days";
import { normalizeCompanyName, normalizeEmail } from "@/common/normalize";
import type { DbOrTx } from "@/db/client";
import { contacts, deals, users } from "@/db/schema";
import { findCompanyByNormalizedName } from "@/modules/contacts/repository";
import { customColumn, type CustomColumn, type CustomField } from "@/modules/custom-fields/values";
import { renameRecords, type RecordNouns } from "@/modules/leads/noun";
import { assertRowCap, CsvImportError, type RefusedRow } from "./csv";

/**
 * What the record imports share (opportunities, notes and tasks;
 * FNC-527, FNC-528): a CSV's history brought in as the records it names,
 * each row checked before anything is written and refused with the reason
 * when it cannot be, never guessed at.
 */

/** A cell by its field, trimmed and at most `max` characters; "" when nothing maps to it. Line breaks are kept (a note's body). */
export function cellOf(row: readonly string[], columns: readonly string[], field: string, max = 500): string {
  const at = columns.indexOf(field);
  return at >= 0 ? (row[at] ?? "").trim().slice(0, max) : "";
}

const DAY_FIRST = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?:[ T](\d{1,2}:\d{2}))?$/;

/** "02/10/2026" (day first, as Fennec writes a date) as "2026-10-02", with its time when it has one; anything else as typed. */
function isoOf(text: string): string {
  const said = text.trim();
  const dmy = DAY_FIRST.exec(said);
  if (!dmy) return said;
  const [, d, m, y, time] = dmy as unknown as [string, string, string, string, string | undefined];
  const day = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  return time ? `${day}T${time.padStart(5, "0")}` : day;
}

/**
 * A moment a cell names: "2026-10-02", "02/10/2026", either with a time, or an
 * export's timestamp with its offset. Without an offset it is business time,
 * and a bare day is its `bound` (`parseBusinessInstant`). Null for anything else.
 */
export function csvInstant(text: string, bound: "start" | "end" | "close"): Date | null {
  return parseBusinessInstant(isoOf(text), bound) ?? null;
}

/** The business day a cell names, as YYYY-MM-DD, or null when it is not a date. */
export function csvDay(text: string): string | null {
  const iso = isoOf(text);
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return parseBusinessInstant(iso, "start") ? iso : null;
  const at = parseBusinessInstant(iso, "start");
  return at ? businessDateString(at) : null;
}

/** The words a date cell takes, for a refusal. */
export const DATE_SHAPE = "write YYYY-MM-DD or DD/MM/YYYY";

/**
 * An import's columns: the guess from its headings, with each heading the
 * caller named in `mapping` (by heading, in any case) set to what they said:
 * one of `allowed` (a field, or skip), `cf:<key>`, or a custom field's label.
 * A list is the screen's own mapping, one entry a column, taken as it is: a
 * value the import does not know is ignored like skip.
 */
export function importColumns<F extends string>(
  headers: readonly string[],
  guessed: readonly (F | CustomColumn)[],
  mapping: Readonly<Record<string, string>> | readonly string[] | undefined,
  allowed: readonly F[],
  fields: readonly CustomField[],
): (F | CustomColumn)[] {
  if (!mapping) return [...guessed];
  if (Array.isArray(mapping)) return headers.map((_, i) => (mapping[i] ?? "skip") as F | CustomColumn);
  const columns = [...guessed];
  const active = fields.filter((f) => !f.archived);
  for (const [heading, said] of Object.entries(mapping as Record<string, string>)) {
    const at = headers.findIndex((h) => h.trim().toLowerCase() === heading.trim().toLowerCase());
    if (at < 0) throw new CsvImportError(`“${heading}” is not a heading in this file. Its headings are ${headers.join(", ")}.`);
    const value = said.trim();
    const field = active.find((f) => customColumn(f.key) === value || f.label.trim().toLowerCase() === value.toLowerCase());
    if ((allowed as readonly string[]).includes(value)) columns[at] = value as F;
    else if (field) columns[at] = customColumn(field.key);
    else {
      const offered = [...allowed, ...active.map((f) => customColumn(f.key))];
      throw new CsvImportError(`“${said}” is not something this import fills. It takes ${offered.join(", ")}.`);
    }
  }
  return columns;
}

export interface ImportUser {
  id: string;
  name: string;
  email: string;
  disabledAt: Date | null;
}

export async function importUsers(db: DbOrTx): Promise<ImportUser[]> {
  return db.select({ id: users.id, name: users.name, email: users.email, disabledAt: users.disabledAt }).from(users);
}

/** The person a cell names by email or name, in any case, or why not. `active`: only someone who can still sign in. */
export function userNamed(people: readonly ImportUser[], said: string, active: boolean): { id: string } | { error: string } {
  const text = said.trim().toLowerCase();
  const offered = people.filter((u) => !active || !u.disabledAt);
  const byEmail = offered.find((u) => u.email.toLowerCase() === text);
  if (byEmail) return { id: byEmail.id };
  const byName = offered.filter((u) => u.name.trim().toLowerCase() === text);
  if (byName.length === 1) return { id: byName[0]!.id };
  if (byName.length > 1) return { error: `${byName.length} people are called “${said.trim()}”: write their email instead.` };
  return { error: `Nobody ${active ? "active " : ""}on the team is called “${said.trim()}”: write their name or email as Settings → People shows it.` };
}

type Found<T> = T | { error: string } | null;

/** The contact a row names, by email first, else by full name (one of them only). Null when the row names none. */
async function contactNamed(db: DbOrTx, said: { email?: string; name?: string }): Promise<Found<{ id: string; companyId: string | null }>> {
  const email = said.email?.trim();
  if (email) {
    const normalized = normalizeEmail(email);
    if (!normalized) return { error: `“${email}” is not an email address.` };
    const [hit] = await db
      .select({ id: contacts.id, companyId: contacts.companyId })
      .from(contacts)
      .where(eq(contacts.normalizedEmail, normalized))
      .limit(1);
    return hit ?? { error: `No contact has the email ${email}.` };
  }
  const name = said.name?.trim();
  if (!name) return null;
  const hits = await db
    .select({ id: contacts.id, companyId: contacts.companyId })
    .from(contacts)
    .where(and(isNull(contacts.archivedAt), sql`lower(trim(${contacts.firstName} || ' ' || ${contacts.lastName})) = lower(${name})`))
    .limit(2);
  if (hits.length === 1) return hits[0]!;
  return hits.length > 1
    ? { error: `More than one contact is called “${name}”: add their email to tell them apart.` }
    : { error: `No contact is called “${name}”.` };
}

/** The company a row names, by its name or one of its aliases, as every import matches one. Null when the row names none. */
async function companyNamed(db: DbOrTx, name: string): Promise<Found<{ id: string }>> {
  const said = name.trim();
  if (!said) return null;
  const normalized = normalizeCompanyName(said);
  const hit = normalized ? await findCompanyByNormalizedName(db, normalized) : null;
  return hit ? { id: hit.id } : { error: `No company is called “${said}”.` };
}

/**
 * The opportunity a row names by its title, in any case, narrowed by the
 * contact or company the row also names. Two of that name is a refusal that
 * says how to tell them apart. Null when the row names none.
 */
async function dealNamed(
  db: DbOrTx,
  title: string,
  within: { contactId?: string; companyId?: string },
): Promise<Found<{ id: string; contactId: string; companyId: string | null }>> {
  const said = title.trim();
  if (!said) return null;
  const hits = await db
    .select({ id: deals.id, contactId: deals.contactId, companyId: deals.companyId })
    .from(deals)
    .where(
      and(
        sql`lower(trim(${deals.title})) = lower(${said})`,
        within.contactId ? eq(deals.contactId, within.contactId) : undefined,
        within.companyId ? eq(deals.companyId, within.companyId) : undefined,
      ),
    )
    .limit(2);
  if (hits.length === 1) return hits[0]!;
  return hits.length > 1
    ? { error: `More than one opportunity is called “${said}”: add the contact's email or the company to tell them apart.` }
    : { error: `No opportunity is called “${said}”${within.contactId || within.companyId ? " for that contact or company" : ""}.` };
}

/** What a record import did with the file, the screen's result and the MCP tool's answer alike. */
export interface RecordImportTally {
  created: number;
  /** Rows already here (the same record, imported before), left as they are. */
  duplicates: RefusedRow[];
  /** Rows refused, each with why. */
  refused: RefusedRow[];
}

/** One row checked before any write: what to write, or why it cannot be. `name` is how the result names the row. */
type RowPlan<P> = { plan: P; name: string } | { problem: string; name: string };

/**
 * The import loop: check each row, write it in a savepoint of its own so a
 * refused row leaves nothing behind, and report what happened to every row.
 * `refusal` reads an error a write threw as words for the person (a required
 * field left blank, a service's own refusal), or null to fail the import.
 * Every reason is in this instance's words for its records.
 */
export async function importRecordRows<P>(
  tx: DbOrTx,
  rows: readonly string[][],
  nouns: RecordNouns,
  plan: (row: string[]) => Promise<RowPlan<P>>,
  write: (sp: DbOrTx, plan: P) => Promise<"created" | "duplicate">,
  refusal: (err: unknown) => string | null,
): Promise<RecordImportTally> {
  assertRowCap(rows as string[][]);
  const tally: RecordImportTally = { created: 0, duplicates: [], refused: [] };
  const words = (text: string) => renameRecords(text, nouns);
  for (const [i, row] of rows.entries()) {
    const checked = await plan(row);
    if ("problem" in checked) {
      tally.refused.push({ row: i + 1, name: checked.name, reason: words(checked.problem) });
      continue;
    }
    try {
      const done = await tx.transaction((sp) => write(sp, checked.plan));
      if (done === "created") tally.created++;
      else tally.duplicates.push({ row: i + 1, name: checked.name, reason: words("Already here") });
    } catch (err) {
      const reason = refusal(err);
      if (reason === null) throw err;
      tally.refused.push({ row: i + 1, name: checked.name, reason: words(reason) });
    }
  }
  return tally;
}

/** The columns that say what a note or a task is on. */
export const TARGET_FIELDS = ["contactEmail", "contactName", "companyName", "dealTitle"] as const;

/** What a row is on: an opportunity, else a contact, else a company. */
interface RowTarget {
  dealId: string | null;
  contactId: string | null;
  companyId: string | null;
}

/**
 * The record a note's or a task's row is on (FNC-528), by the columns it
 * maps: an opportunity's title (the contact or company beside it telling two
 * of that name apart), else the contact (email, else full name), else the
 * company. Null when the row names nothing; a name that finds nothing, or two
 * of them, is the row's refusal.
 */
export async function targetNamed(db: DbOrTx, row: readonly string[], columns: readonly string[]): Promise<RowTarget | { error: string } | null> {
  const get = (field: (typeof TARGET_FIELDS)[number]) => cellOf(row, columns, field, 300);
  const contact = await contactNamed(db, { email: get("contactEmail"), name: get("contactName") });
  if (contact && "error" in contact) return contact;
  const company = await companyNamed(db, get("companyName"));
  if (company && "error" in company) return company;
  const deal = await dealNamed(db, get("dealTitle"), { contactId: contact?.id, companyId: company?.id });
  if (deal && "error" in deal) return deal;
  if (deal) return { dealId: deal.id, contactId: deal.contactId, companyId: deal.companyId };
  if (contact) return { dealId: null, contactId: contact.id, companyId: contact.companyId };
  if (company) return { dealId: null, contactId: null, companyId: company.id };
  return null;
}

/** What a row is on, as a review shows it. */
export function targetText(row: readonly string[], columns: readonly string[]): string {
  const get = (field: (typeof TARGET_FIELDS)[number]) => cellOf(row, columns, field, 120);
  return get("dealTitle") || get("contactName") || get("contactEmail") || get("companyName");
}
