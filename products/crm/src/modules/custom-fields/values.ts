import type { Tone } from "@/common/tones";
import { normalizeEmail } from "@/common/normalize";
import { FALLBACK_CURRENCY, formatCentimes, parseAmountToCentimes } from "@/common/money";
import { humanizeOption } from "@/modules/leads/constants";

/**
 * Custom fields (runtime configurability; Anselm, Corwin): what a
 * field is, and the one rule for what a record may hold in it. The record page,
 * a CSV export and the MCP tools all go through `parseCustomValue`, so a value
 * the page refuses is refused to an agent in the same words.
 *
 * Money and relations came second (Corwin): a money value is an amount
 * with its currency, a relation the id of one other record (`MoneyValue`,
 * `CustomField.target`).
 */

export const CUSTOM_ENTITIES = ["lead", "contact", "company", "deal", "partner", "partner_lead"] as const;
export type CustomEntity = (typeof CUSTOM_ENTITIES)[number];
export const isCustomEntity = (value: string): value is CustomEntity => (CUSTOM_ENTITIES as readonly string[]).includes(value);

/**
 * What a link to a record can point at. Partners and partnership leads carry
 * fields of their own (PART-09) but are not link targets yet: the
 * record pickers search the four sales record types.
 */
export const LINK_TARGETS = ["lead", "contact", "company", "deal"] as const;
export type LinkTarget = (typeof LINK_TARGETS)[number];
export const isLinkTarget = (value: string): value is LinkTarget => (LINK_TARGETS as readonly string[]).includes(value);

/** The lists a custom field can be a column on today (Corwin), as the add-field form names it; the others put it in their CSV only. */
export const LISTED: Record<CustomEntity, string | null> = {
  lead: "the Leads list",
  contact: "the Contacts list",
  company: "the Companies list",
  deal: "the Opportunities list",
  partner: "the Partners list",
  partner_lead: "the Partnership leads list",
};

/** The catalogue's words for them (data-model/catalog.ts), so Customize labels both kinds alike. */
export const CUSTOM_FIELD_TYPES = [
  "text",
  "textarea",
  "number",
  "date",
  "checkbox",
  "select",
  "multiselect",
  "url",
  "email",
  "phone",
  "money",
  "relation",
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];
export const isCustomFieldType = (value: string): value is CustomFieldType =>
  (CUSTOM_FIELD_TYPES as readonly string[]).includes(value);

/**
 * A money value as a record holds it (Corwin): whole cents as a string
 * beside the currency, the shape every amount in Fennec has. Never added to an
 * amount in another currency.
 */
interface MoneyValue {
  amountCentimes: string;
  currency: string;
}

/** What each record type's ids start with: a relation holds one of its target's. */
export const ID_PREFIX: Record<LinkTarget, string> = { lead: "lead_", contact: "cnt_", company: "cmp_", deal: "dl_" };
/** One record of each type, in words. */
export const RECORD_NOUN: Record<CustomEntity, string> = {
  lead: "lead",
  contact: "contact",
  company: "company",
  deal: "opportunity",
  partner: "partner",
  partner_lead: "partnership lead",
};

/** The two types whose values come from a list. */
export const hasOptions = (type: string) => type === "select" || type === "multiselect";

export interface CustomOption {
  /** What records store. Made once from the first label; never changes. */
  value: string;
  label: string;
  tone?: Tone | null;
  /** Off the dropdown; records that hold it keep it. */
  archived?: boolean;
}

export interface CustomField {
  id: string;
  entity: CustomEntity;
  /** The stable id: what records, reports and the tools key on. */
  key: string;
  label: string;
  type: CustomFieldType;
  options: CustomOption[];
  /** A column on the record type's list, and in list rows over MCP. */
  inList: boolean;
  position: number;
  archived: boolean;
  /** A relation's record type: what its one linked record is. Set once, with the field. */
  target?: LinkTarget | null;
  /**
   * A money field's currencies: the workspace's (Settings → Currencies), its
   * default first. Filled when the fields are read, so a form, an import and a
   * write all offer and accept the same ones.
   */
  currencies?: string[];
}

/** A refusal written for a person: the page shows it, and MCP passes it through (mcp/errors.ts). */
export class CustomFieldError extends Error {}

const LIMITS = { text: 500, textarea: 5000, url: 500, phone: 40 } as const;
const MULTI_MAX = 20;
const TRUE = new Set(["true", "yes", "y", "1", "on"]);
const FALSE = new Set(["false", "no", "n", "0", "off"]);

function isDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** The option `raw` names, by value or label in any case; the record's current value is always accepted. */
function optionFor(field: Pick<CustomField, "label" | "options">, raw: string, current: readonly string[]): string {
  const said = raw.trim().toLowerCase();
  const found = field.options.find((o) => o.value === raw.trim() || o.label.trim().toLowerCase() === said);
  if (found && (!found.archived || current.includes(found.value))) return found.value;
  if (current.includes(raw.trim())) return raw.trim();
  const offered = field.options.filter((o) => !o.archived).map((o) => o.label);
  throw new CustomFieldError(
    `“${raw.trim()}” is not one of ${field.label}'s options${offered.length ? `: ${offered.join(", ")}` : " (it has none yet)"}.`,
  );
}

/** Whole cents as the plain decimal a box starts with: "1250050" is "12500.50", "1250000" is "12500". */
function centimesToDecimal(centimes: string): string {
  const value = BigInt(centimes);
  const abs = value < 0n ? -value : value;
  const cents = abs % 100n;
  return `${value < 0n ? "-" : ""}${abs / 100n}${cents ? `.${cents.toString().padStart(2, "0")}` : ""}`;
}

/** A stored money value, or null for anything else. */
function moneyOf(value: unknown): MoneyValue | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { amountCentimes, currency } = value as Record<string, unknown>;
  return typeof amountCentimes === "string" && /^-?\d+$/.test(amountCentimes) && typeof currency === "string"
    ? { amountCentimes, currency }
    : null;
}

/** "USD 12 500.50", "12 500,50 usd", "12500": an amount with its currency before or after it, or none. */
const MONEY_TEXT = /^([a-z]{3})?\s*(-?[\d\s.,]*\d)\s*([a-z]{3})?$/i;
/** Below a thousand billion: past that it is a typo, and a report's sum stays exact. */
const MONEY_MAX = 10n ** 14n;

/**
 * A money value from what somebody sent (Corwin): "12 500.50 USD" (a
 * form, a CSV cell), { amount: "12 500.50", currency: "USD" } (an agent), or
 * the stored { amountCentimes, currency } back again. No currency is the
 * field's first, the workspace default. The currency is one of the field's,
 * or the one the record already holds.
 */
function parseMoney(field: Pick<CustomField, "label" | "currencies">, raw: unknown, current: unknown): MoneyValue {
  const name = field.label;
  // The workspace's default currency (`listCustomFields` puts it first); a pure caller
  // without the list, the default a workspace has before it names one.
  const shape = `${name} is an amount with its currency, such as 12 500.50 ${field.currencies?.[0] ?? FALLBACK_CURRENCY}.`;
  let amount: string | undefined;
  let centimes: string | undefined;
  let code: string | undefined;
  if (typeof raw === "number" && Number.isFinite(raw)) amount = String(raw);
  else if (typeof raw === "string") {
    const said = MONEY_TEXT.exec(raw.trim().replace(/\u2212/g, "-"));
    if (!said) throw new CustomFieldError(shape);
    if (said[1] && said[3] && said[1].toUpperCase() !== said[3].toUpperCase()) throw new CustomFieldError(shape);
    amount = said[2];
    code = said[1] ?? said[3];
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    if (typeof o.amountCentimes === "string" && /^-?\d+$/.test(o.amountCentimes)) centimes = o.amountCentimes;
    else if (typeof o.amount === "string" || typeof o.amount === "number") amount = String(o.amount);
    else throw new CustomFieldError(shape);
    if (o.currency !== undefined && o.currency !== null) {
      if (typeof o.currency !== "string") throw new CustomFieldError(shape);
      code = o.currency;
    }
  } else throw new CustomFieldError(shape);

  let cents: bigint;
  try {
    cents = centimes !== undefined ? BigInt(centimes) : parseAmountToCentimes(amount!.trim());
  } catch {
    throw new CustomFieldError(shape);
  }
  if ((cents < 0n ? -cents : cents) >= MONEY_MAX) throw new CustomFieldError(`${name} is too large an amount.`);

  const currency = (code ?? field.currencies?.[0] ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new CustomFieldError(shape);
  const held = moneyOf(current)?.currency;
  if (field.currencies && !field.currencies.includes(currency) && currency !== held) {
    throw new CustomFieldError(`${name} is in one of this workspace's currencies: ${field.currencies.join(", ")}.`);
  }
  return { amountCentimes: cents.toString(), currency };
}

/**
 * What a record stores for `raw` in `field`, or null to clear it (null,
 * undefined, "" and [] all clear). `current` is the value the record holds now,
 * so an archived option it already has can be saved again. Throws a
 * `CustomFieldError` naming the field when the value does not fit.
 */
export function parseCustomValue(
  field: Pick<CustomField, "label" | "type" | "options" | "target" | "currencies">,
  raw: unknown,
  current?: unknown,
): string | number | boolean | string[] | MoneyValue | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  if (Array.isArray(raw) && raw.length === 0) return null;
  const name = field.label;
  const text = () => {
    if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
    if (typeof raw !== "string") throw new CustomFieldError(`${name} takes text.`);
    return raw.trim();
  };

  switch (field.type) {
    case "text":
    case "textarea": {
      const value = text();
      if (value.length > LIMITS[field.type]) throw new CustomFieldError(`${name} is at most ${LIMITS[field.type]} characters.`);
      return value;
    }
    case "number": {
      const value = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw.replace(/[\s  ]/g, "")) : NaN;
      if (typeof raw === "string" && !/^-?\d+(\.\d+)?$/.test(raw.replace(/[\s  ]/g, ""))) {
        throw new CustomFieldError(`${name} is a number, such as 1200 or 12.5.`);
      }
      if (!Number.isFinite(value) || Math.abs(value) >= 1e15) throw new CustomFieldError(`${name} is a number, such as 1200 or 12.5.`);
      return value;
    }
    case "date": {
      const value = text();
      if (!isDay(value)) throw new CustomFieldError(`${name} is a date, written YYYY-MM-DD.`);
      return value;
    }
    case "checkbox": {
      if (typeof raw === "boolean") return raw;
      const said = String(raw).trim().toLowerCase();
      if (TRUE.has(said)) return true;
      if (FALSE.has(said)) return false;
      throw new CustomFieldError(`${name} is yes or no.`);
    }
    case "select": {
      const held = typeof current === "string" ? [current] : [];
      return optionFor(field, text(), held);
    }
    case "multiselect": {
      const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : typeof raw === "string" ? raw.split(",") : null;
      if (!parts) throw new CustomFieldError(`${name} takes a list of its options.`);
      const held = Array.isArray(current) ? current.map(String) : [];
      const values = [...new Set(parts.filter((p) => p.trim()).map((p) => optionFor(field, p, held)))];
      if (values.length > MULTI_MAX) throw new CustomFieldError(`${name} holds at most ${MULTI_MAX} options.`);
      return values.length ? values : null;
    }
    case "url": {
      const value = text();
      // A bare domain is a website: "acme.com" is https://acme.com.
      const href = /^https?:\/\//i.test(value) ? value : /^[a-z][a-z0-9+.-]*:/i.test(value) ? null : `https://${value}`;
      let ok = false;
      try {
        ok = href !== null && new URL(href).hostname.includes(".");
      } catch {
        ok = false;
      }
      if (!ok || href!.length > LIMITS.url) throw new CustomFieldError(`${name} is a web address, such as https://example.com.`);
      return href!;
    }
    case "email": {
      const value = normalizeEmail(text());
      if (!value) throw new CustomFieldError(`${name} is an email address, such as name@example.com.`);
      return value;
    }
    case "phone": {
      const value = text();
      if (!/\d/.test(value) || value.length > LIMITS.phone) throw new CustomFieldError(`${name} is a phone number of at most 40 characters.`);
      return value;
    }
    case "money":
      return parseMoney(field, raw, current);
    case "relation": {
      // A name is looked up by `setCustomValues`, which has the database; what reaches here is an id.
      const value = text();
      const target = field.target ?? "company";
      if (!value.startsWith(ID_PREFIX[target]) || !/^[a-z]+_[0-9a-z]{4,60}$/.test(value)) {
        throw new CustomFieldError(`${name} links to one ${RECORD_NOUN[target]}: send its id (${ID_PREFIX[target]}…) or its name.`);
      }
      return value;
    }
  }
}

/** An option's label, else the stored value tidied. */
const optionLabel = (field: Pick<CustomField, "options">, value: string) =>
  field.options.find((o) => o.value === value)?.label ?? humanizeOption(value);

/** A linked record as a page shows it: its name and where it opens. */
export interface LinkedRecord {
  name: string;
  href: string;
}
/** Linked records by id (`relationNames`): an id missing from it is a record deleted or archived, shown as nothing. */
export type RelationNames = ReadonlyMap<string, LinkedRecord>;

/**
 * A stored value as people read it, or null when there is none: a list shows
 * it, a CSV writes it, a record page draws it. Dates stay YYYY-MM-DD, the one
 * spelling a spreadsheet and an import both read back. Money reads
 * "12 500.50 USD", which an import reads back too. A relation is its record's
 * name from `names`, or its id when no names were looked up.
 */
export function customValueText(field: Pick<CustomField, "type" | "options">, value: unknown, names?: RelationNames): string | null {
  if (value === null || value === undefined || value === "") return null;
  switch (field.type) {
    case "money": {
      const money = moneyOf(value);
      return money ? formatCentimes(money.amountCentimes, money.currency) : null;
    }
    case "relation":
      return names ? (names.get(String(value))?.name ?? null) : String(value);
    case "checkbox":
      return value === true ? "Yes" : value === false ? "No" : String(value);
    case "select":
      return optionLabel(field, String(value));
    case "multiselect":
      return Array.isArray(value) ? value.map((v) => optionLabel(field, String(v))).join(", ") || null : String(value);
    case "number":
      return typeof value === "number" ? value.toLocaleString("en-GB", { maximumFractionDigits: 6 }) : String(value);
    default:
      return String(value);
  }
}

/**
 * A stored value as a screen shows it: `customValueText`, but a date reads
 * DD/MM/YYYY like every other date on Fennec's pages. CSV keeps YYYY-MM-DD.
 */
export function customValueShown(field: Pick<CustomField, "type" | "options">, value: unknown, names?: RelationNames): string | null {
  const text = customValueText(field, value, names);
  const day = field.type === "date" && text ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null;
  return day ? `${day[3]}/${day[2]}/${day[1]}` : text;
}

/**
 * What a list sorted in the browser ranks a value by (the Opportunities table):
 * money as [currency, cents], so currencies are never ranked against
 * each other, a number as itself, anything else as `customValueText` reads it
 * (a date YYYY-MM-DD). Null for none.
 */
export function customSortValue(field: Pick<CustomField, "type" | "options">, value: unknown, names?: RelationNames): string | number | [string, number] | null {
  if (field.type === "money") {
    const money = moneyOf(value);
    return money ? [money.currency, Number(money.amountCentimes)] : null;
  }
  if (field.type === "number") return typeof value === "number" ? value : null;
  return customValueText(field, value, names);
}

/** A stored value as its input box starts: what typing it again would save. */
export function customValueInput(field: Pick<CustomField, "type" | "options">, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (field.type === "checkbox") return value === true ? "true" : value === false ? "false" : "";
  if (field.type === "multiselect") return customValueText(field, value) ?? "";
  if (field.type === "money") {
    const money = moneyOf(value);
    return money ? `${centimesToDecimal(money.amountCentimes)} ${money.currency}` : "";
  }
  return String(value);
}

/**
 * A CSV with the record type's active custom fields appended under their
 * labels (Corwin), each row's values as `customValueText` writes them.
 * `values` runs alongside `rows`, one object per row.
 */
export function withCustomColumns(
  headers: string[],
  rows: string[][],
  fields: readonly CustomField[],
  values: readonly (Record<string, unknown> | undefined)[],
  /** A relation's records by id, so the cell names the record (an import reads a name back). */
  names?: RelationNames,
): [string[], string[][]] {
  const shown = fields.filter((f) => !f.archived);
  return [
    [...headers, ...shown.map((f) => f.label)],
    rows.map((row, i) => [...row, ...shown.map((f) => customValueText(f, values[i]?.[f.key], names) ?? "")]),
  ];
}

/** Nothing held: what a create form leaves blank and a conversion or a merge may fill. */
const isBlank = (value: unknown) => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/**
 * The name a create form posts a field under. A multi-select posts its values
 * joined by commas, as `parseCustomValue` reads them; money posts its amount
 * here and its currency under `<name>.currency`.
 */
export const customInputName = (key: string) => `cf.${key}`;

/**
 * What a create form typed into the record type's active fields, by key
 * (Corwin): the boxes left blank are left out, so a new record holds
 * only what somebody said. `setCustomValues` checks each one.
 */
export function customFormValues(form: { get(name: string): unknown }, fields: readonly CustomField[]): Record<string, string> {
  const values: Record<string, string> = {};
  for (const f of fields) {
    if (f.archived) continue;
    const raw = form.get(customInputName(f.key));
    if (typeof raw !== "string" || !raw.trim()) continue;
    const currency = f.type === "money" ? form.get(`${customInputName(f.key)}.currency`) : null;
    values[f.key] = typeof currency === "string" && currency ? `${raw.trim()} ${currency}` : raw;
  }
  return values;
}

/** Two types a value may cross between on a conversion: long and short text read alike. */
const TEXTS: readonly CustomFieldType[] = ["text", "textarea"];

/**
 * Lead to opportunity (Corwin): the values a converted lead hands to its
 * opportunity, or to its person once they are a contact, by key.
 *
 * The rule: a lead's value goes to the target record type's active field with
 * the same key, when the two fields are the same type (short and long text
 * count as one) and the value fits the target as `parseCustomValue` judges it
 * (a dropdown matches its option by label, so two fields whose options read
 * alike agree even where their stored values differ). It only fills a blank:
 * what the opportunity or the contact already holds stays. It is a copy, so
 * the lead keeps every value, and a value with no matching field, or one the
 * target refuses, simply stays on the lead.
 */
export function carriedValues(
  from: readonly CustomField[],
  values: Record<string, unknown> | null | undefined,
  to: readonly CustomField[],
  held: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const source = new Map(from.filter((f) => !f.archived).map((f) => [f.key, f]));
  const out: Record<string, unknown> = {};
  for (const target of to) {
    const field = source.get(target.key);
    const value = values?.[target.key];
    if (target.archived || !field || isBlank(value) || !isBlank(held?.[target.key])) continue;
    if (field.type !== target.type && !(TEXTS.includes(field.type) && TEXTS.includes(target.type))) continue;
    // A dropdown's stored value is its own slug: the target is offered the label.
    const label = (v: unknown) => field.options.find((o) => o.value === v)?.label ?? String(v);
    const raw = field.type === "select" ? label(value) : field.type === "multiselect" && Array.isArray(value) ? value.map(label) : value;
    try {
      const parsed = parseCustomValue(target, raw);
      if (parsed !== null) out[target.key] = parsed;
    } catch (error) {
      if (!(error instanceof CustomFieldError)) throw error;
    }
  }
  return out;
}

/** What a CSV import's mapping names a custom field as: `cf:<key>`, beside the built-in field names. */
export type CustomColumn = `cf:${string}`;
export const customColumn = (key: string): CustomColumn => `cf:${key}`;
const isCustomColumn = (value: string): value is CustomColumn => value.startsWith("cf:");

/** The custom fields as choices in an import's "Imports as" list, under their labels. */
export function customColumnLabels(fields: readonly CustomField[]): Record<CustomColumn, string> {
  return Object.fromEntries(fields.filter((f) => !f.archived).map((f) => [customColumn(f.key), f.label]));
}

/**
 * An import's column mapping with every heading that names an active custom
 * field, by its label or its key in any case, mapped to it (Corwin).
 * The exact name wins over the built-in guess: "Industry tier" is the field
 * called that, not the Vertical its word "industry" would have guessed.
 */
export function mapCustomHeaders<F extends string>(headers: readonly string[], mapping: readonly F[], fields: readonly CustomField[]): (F | CustomColumn)[] {
  const active = fields.filter((f) => !f.archived);
  return headers.map((raw, i) => {
    const said = raw.trim().toLowerCase();
    const field = said ? active.find((f) => f.label.trim().toLowerCase() === said || f.key === said) : undefined;
    return field ? customColumn(field.key) : mapping[i]!;
  });
}

/** The built-in part of a mapping: each custom column read as `skip`, for the parsers that know only their own fields. */
export const builtinMapping = <F extends string>(mapping: readonly (F | CustomColumn)[]): (F | "skip")[] =>
  mapping.map((m) => (isCustomColumn(m) ? "skip" : m));

/**
 * One CSV row's custom values, by key, each checked by `parseCustomValue`, or
 * the first refusal in the field's words for the importer to report against
 * the row. A blank cell is left out, so an import fills and never clears.
 */
export function rowCustomValues(
  row: readonly string[],
  mapping: readonly string[],
  fields: readonly CustomField[],
): { values: Record<string, unknown> } | { error: string } {
  const values: Record<string, unknown> = {};
  for (const [i, column] of mapping.entries()) {
    if (!isCustomColumn(column)) continue;
    const field = fields.find((f) => !f.archived && customColumn(f.key) === column);
    if (!field) continue;
    try {
      // A relation's cell may name its record: `setCustomValues` looks it up as it writes (Corwin).
      const value = field.type === "relation" ? (row[i] ?? "").trim() || null : parseCustomValue(field, row[i] ?? "");
      if (value !== null) values[field.key] = value;
    } catch (error) {
      if (error instanceof CustomFieldError) return { error: error.message };
      throw error;
    }
  }
  return { values };
}

/**
 * A one-step import's refusal for the custom values its rows got wrong (the
 * leads import, which refuses a whole file the way it refuses a lead source
 * off the list): each refusal once, with the rows that met it.
 */
export function customRowsRefusal(rows: ReadonlyMap<string, readonly number[]>): string {
  const named = [...rows].slice(0, 10).map(([why, at]) => {
    const more = at.length > 5 ? ` and ${at.length - 5} more` : "";
    return `${at.length > 1 ? "Rows" : "Row"} ${at.slice(0, 5).join(", ")}${more}: ${why}`;
  });
  if (rows.size > 10) named.push(`and ${rows.size - 10} more.`);
  return `${named.join(" ")} Nothing was imported.`;
}

/** A wizard's preview rows with each row's first refused custom value as its problem, so the review lists it and the import skips it. */
export function withCustomProblems<R extends { index: number; problem: string | null }>(
  preview: R[],
  rows: readonly string[][],
  mapping: readonly string[],
  fields: readonly CustomField[],
): R[] {
  return preview.map((r) => {
    const read = r.problem ? null : rowCustomValues(rows[r.index] ?? [], mapping, fields);
    return read && "error" in read ? { ...r, problem: read.error } : r;
  });
}
