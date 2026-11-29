import { and } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { appSettings } from "@/db/schema";
import { renameLead } from "@/modules/leads/noun";
import { getSettings, leadSourcesSaved, optionSlug, SettingsError, settingsFrom, type Settings } from "./registry";

/**
 * How a typed lead source, currency or dropdown value is checked against the
 * list this instance offers. Lives beside the registry, not in it, so the
 * registry stays the declaration of the keys; `registry.ts` re-exports these,
 * so every import path is unchanged.
 */

/**
 * Whether a dropdown value is one this instance offers.
 *
 * The counterpart to `resolveCurrency` for the two option lists, and it exists
 * for the same reason: the offered set is a row in a table now, so a `z.enum`
 * over the compiled-in list cannot express it, and every path that closes the
 * set has to close it on the SAME list the dropdown was rendered from.
 *
 * Blank is always offered — it clears the column, which is what picking the
 * "—" option means on every one of these pickers.
 *
 * This is the forms' check, made where a dropdown was the only input, so it
 * holds on the list the dropdown was drawn from even before an admin has saved
 * one. Every other path writing a lead source goes through `resolveLeadSource`.
 */
export function offeredOption(list: readonly string[], value: string | null | undefined): boolean {
  return !value || list.includes(value);
}

// The template is renamed, never the typed value: "Lead gen" is the person's
// words. A person reads it on the forms and an import, an agent over MCP, so it
// names both places the list lives.
const notALeadSource = (list: readonly string[], noun: readonly string[]) =>
  `${renameLead("not one of this workspace's lead sources", noun)}: ${list.join(", ")} (${renameLead("Settings → Picklists → Lead sources", noun)}; list_settings → lead_sources for an agent). Use one of those or leave it blank.`;

/** What every path refusing a lead source says: the value, the list, and where an agent reads it. */
export function leadSourceRefusal(typed: string, list: readonly string[], noun: readonly string[]): string {
  return `“${typed}” is ${notALeadSource(list, noun)}`;
}

/**
 * The same refusal for a whole import: every value off the list at once, with
 * the 1-based rows it is on ("Rows 2, 7: “ZoomInfo”; Row 12: “Trade fair”. Each
 * is not one of …"), so one upload names everything the file needs fixing.
 *
 * ponytail: five row numbers a value and ten values, so a file that is off the
 * list on every row still fits the form; the rest are counted, not named.
 */
export function leadSourceRowsRefusal(
  rows: ReadonlyMap<string, readonly number[]>,
  list: readonly string[],
  noun: readonly string[],
): string {
  const named = [...rows].slice(0, 10).map(([typed, at]) => {
    const more = at.length > 5 ? ` and ${at.length - 5} more` : "";
    return `${at.length > 1 ? "Rows" : "Row"} ${at.slice(0, 5).join(", ")}${more}: “${typed}”`;
  });
  if (rows.size > 10) named.push(`and ${rows.size - 10} more`);
  return `${named.join("; ")}. ${rows.size === 1 ? "It" : "Each"} is ${notALeadSource(list, noun)}`;
}

/**
 * The list an admin has saved, with the workspace's word for a lead for the
 * refusal; null until one is saved, while a lead source is still the free text
 * it always was. An import reads it once for every row.
 *
 * One read says both whether a list is saved and what it holds:
 * `createInboundLead` asks once per imported row, inside the import's transaction.
 */
export async function savedLeadSources(db: DbOrTx): Promise<{ list: string[]; noun: string[] } | null> {
  const rows = await db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings);
  if (!leadSourcesSaved(rows)) return null;
  const { leadSources, leadNoun } = settingsFrom(rows);
  return { list: leadSources, noun: leadNoun };
}

/**
 * The lead-source guard every write of `leads.lead_source` and
 * `contacts.lead_source` runs a value through (Bastian's PRD
 * section 6: "every way of writing a lead refuses a value not on the list").
 * The counterpart to `resolveCurrency`, and in the service for the same reason:
 * the form, the CSV import and the MCP tools all pass through it.
 *
 * - Undefined is "not being written" and passes through. Blank clears, and so
 *   does whitespace, which comes back as "" for the caller to store as NULL.
 * - Until an admin saves the list, the value passes through as given. The
 *   column was free text for every path but the two lead forms, and a fixed
 *   list arriving with a deploy is a change nobody chose, so it starts the
 *   day the list is saved. A fresh install saves one at bootstrap.
 * - `current` is what the record already says, accepted as it is: the edit
 *   forms post every field, and refusing an old source would make a lead
 *   uneditable over a field nobody touched. `map-lead-sources.ts` moves those.
 * - Otherwise the value must be on the list, matched however it was written
 *   ("Inbound / Website" is inbound_website), and the option is what is stored.
 */
export async function resolveLeadSource(
  db: DbOrTx,
  raw: string | null | undefined,
  current?: string | null,
): Promise<string | null | undefined> {
  const typed = raw?.trim();
  if (!typed) return raw == null ? raw : "";
  const saved = await savedLeadSources(db);
  if (!saved) return raw;
  if (current?.trim() === typed) return current;
  const option = optionSlug(typed);
  if (saved.list.includes(option)) return option;
  throw new SettingsError(leadSourceRefusal(typed, saved.list, saved.noun));
}

/**
 * A lead source that arrives with a lead nobody typed: LinkedIn capture's
 * "linkedin", Lusha prospecting's "lusha", what a web form sent. Refusing those
 * would lose the lead (a paid Lusha reveal, an enquiry nobody sends twice), so
 * off the list the lead arrives with no source and a warning in the log.
 * In development the refusal is thrown instead, so a list that dropped
 * "linkedin" is noticed by whoever is changing it rather than months later.
 */
export async function intakeLeadSource(
  db: DbOrTx,
  value: string | null | undefined,
): Promise<string | null | undefined> {
  try {
    return await resolveLeadSource(db, value);
  } catch (err) {
    if (!(err instanceof SettingsError) || process.env.NODE_ENV === "development") throw err;
    console.warn(`[lead-source] ${err.message} The lead was created without one.`);
    return null;
  }
}

/**
 * The currency guard every write path runs a code through: blank means the
 * instance's default, anything not on its list is refused by name.
 *
 * A `z.enum` cannot do this — the list is a row in a table now, not a literal
 * union — so the invariant lives in the service, where the browser form and the
 * MCP tool both pass through it. See the same argument in `sites.ts`.
 */
export async function resolveCurrency(
  db: DbOrTx,
  raw: string | null | undefined,
  /**
   * What the record being written already carries, when there is one.
   *
   * It does two jobs, and both are about not moving money nobody asked to
   * move. A blank input on an update means "leave it alone", not "reset to the
   * workspace default" — the edit form posts every field, so an empty currency
   * would silently re-denominate the deal. And a code that is already on the
   * record is always accepted, even if the workspace has since dropped it:
   * otherwise removing a currency from Settings makes every old deal in it
   * permanently uneditable, because the form posts the deal's own currency back
   * on every save.
   */
  current?: string | null,
): Promise<string> {
  const { currencies, defaultCurrency } = await getSettings(db);
  const code = String(raw ?? "").trim().toUpperCase();
  if (!code) return current ?? defaultCurrency;
  if (current && code === current.trim().toUpperCase()) return code;
  if (!currencies.includes(code)) {
    throw new SettingsError(
      `${code} is not one of this workspace's currencies (${currencies.join(", ")}). Add it on Settings → Currencies.`,
    );
  }
  return code;
}
