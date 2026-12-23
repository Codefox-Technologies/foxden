import type { DbOrTx } from "@/db/client";
import { appSettings } from "@/db/schema";
import { renameLead } from "@/modules/leads/noun";
import { getSettings, leadSourcesSaved, optionSlug, SettingsError, settingsFrom } from "./registry";

/** `registry.ts` re-exports these. */

/**
 * The forms' check: the offered set is a table row, so a `z.enum` cannot express it. Blank is always
 * offered, since it clears the column. Every other path writing a lead source must go through
 * `resolveLeadSource`.
 */
export function offeredOption(list: readonly string[], value: string | null | undefined): boolean {
  return !value || list.includes(value);
}

// The template is renamed, never the typed value: "Lead gen" is the person's words.
const notALeadSource = (list: readonly string[], noun: readonly string[]) =>
  `${renameLead("not one of this workspace's lead sources", noun)}: ${list.join(", ")} (${renameLead("Settings → Fields and lists → Lead sources", noun)}; list_settings → lead_sources for an agent). Use one of those or leave it blank.`;

/** One sentence for every path that refuses a lead source. */
export function leadSourceRefusal(typed: string, list: readonly string[], noun: readonly string[]): string {
  return `“${typed}” is ${notALeadSource(list, noun)}`;
}

/**
 * Every value off the list at once, with the 1-based rows it is on. Five row numbers a value and ten
 * values, so the refusal still fits the form; the rest are counted.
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
 * null until an admin saves a list: until then a lead source is free text. An import reads this once for
 * every row.
 */
export async function savedLeadSources(db: DbOrTx): Promise<{ list: string[]; noun: string[] } | null> {
  const rows = await db.select({ key: appSettings.key, value: appSettings.value }).from(appSettings);
  if (!leadSourcesSaved(rows)) return null;
  const { leadSources, leadNoun } = settingsFrom(rows);
  return { list: leadSources, noun: leadNoun };
}

/**
 * Every write of `leads.lead_source` and `contacts.lead_source` must go through this. Undefined passes
 * through (not being written); blank clears. Until an admin saves the list the value passes as given.
 * `current` is accepted as it is: the edit forms post every field, so refusing an old source would make
 * the lead uneditable. Otherwise the value must be on the list, however it was written, and the option is
 * what is stored.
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
 * For a lead nobody typed (a capture, a paid reveal, a web form): off the list it arrives with no source
 * and a warning in the log, because refusing would lose the lead. In development it throws, so a list that
 * dropped a needed value is noticed.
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
 * Blank means the instance's default; a code not on its list is refused by name. In the service, so the
 * form and the MCP tool both pass through it.
 */
export async function resolveCurrency(
  db: DbOrTx,
  raw: string | null | undefined,
  /**
   * What the record already carries. A blank on an update leaves it alone, or the edit form, which posts
   * every field, would silently re-denominate the deal. And its own code is always accepted, even if the
   * workspace has dropped it, or every old deal in it would be uneditable.
   */
  current?: string | null,
): Promise<string> {
  const { currencies, defaultCurrency } = await getSettings(db);
  const code = String(raw ?? "").trim().toUpperCase();
  if (!code) return current ?? defaultCurrency;
  if (current && code === current.trim().toUpperCase()) return code;
  if (!currencies.includes(code)) {
    throw new SettingsError(
      `${code} is not one of this workspace's currencies (${currencies.join(", ")}). Add it on Settings → Workspace.`,
    );
  }
  return code;
}
