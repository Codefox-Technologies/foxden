import type { Tone } from "@/common/tones";

/** No server imports: client forms use these too. */
/**
 * What an instance that has never configured its dropdowns offers; the live lists are `leadSources` and
 * `companySizes` in `modules/settings/registry.ts`. The form schemas check length only, never a `z.enum`
 * of these, or a configured option would be shown and then refused. Lusha's headcount mapping lands on the
 * size bands (`lusha/company-mapping.ts`).
 */
export const LEAD_SOURCES = ["website", "referral", "linkedin", "event", "outbound", "other"] as const;

export const COMPANY_SIZES = [
  "micro_sme",
  "sme",
  "mid_market",
  "enterprise",
  "large_enterprise",
] as const;

/**
 * For code with no translator, such as the report engine over MCP. Must equal `messages/en.json`
 * (`leads.new.leadSourceOptions`, `leads.new.companySizeOptions`). Maps, because the keys come from typed
 * text and an object would answer "constructor".
 */
export const LEAD_SOURCE_LABELS: ReadonlyMap<string, string> = new Map([
  ["lusha", "Lusha"],
  ["linkedin", "LinkedIn"],
  ["sales_navigator", "Sales Navigator"],
  ["fullenrich", "FullEnrich"],
  ["referral", "Referral"],
  ["website", "Website"],
  ["partner_referral", "Partner Referral"],
  ["cold_call", "Cold Call"],
  ["cold_email", "Cold Email"],
  ["inbound_website", "Inbound / Website"],
  ["event", "Event"],
  ["self_gen", "Self Gen"],
  ["other", "Other"],
]);

export const COMPANY_SIZE_LABELS: ReadonlyMap<string, string> = new Map([
  ["micro_sme", "Micro / SME (1–49)"],
  ["sme", "SME (50–249)"],
  ["mid_market", "Mid-Market (250–999)"],
  ["enterprise", "Enterprise (1,000–4,999)"],
  ["large_enterprise", "Large Enterprise (5,000+)"],
]);

/**
 * Keeps the stored value selectable when it is not one of `values`. A `<select>` whose `defaultValue`
 * matches no option renders the blank one, so saving the edit form for another field would silently clear
 * the column.
 */
export function optionsWithStored<T extends string>(
  values: readonly T[],
  stored: string,
  label: (value: T) => string,
): { value: string; label: string }[] {
  const known = values.map((v) => ({ value: v as string, label: label(v) }));
  return stored && !(values as readonly string[]).includes(stored)
    ? [{ value: stored, label: stored }, ...known]
    : known;
}

/** For an option the message catalogue does not know: next-intl renders a missing key as the key path. */
export function humanizeOption(value: string): string {
  const words = value.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : value;
}

export type PicklistName = "lead_source" | "company_size";

/**
 * Only values with a row are present, archived ones included, so an old record keeps its label. Plain
 * objects rather than Maps, so a page can hand them to a client form.
 */
export interface PicklistLook {
  label: string | null;
  tone: Tone | null;
  isDefault: boolean;
}
export type PicklistLooks = Readonly<Record<PicklistName, Readonly<Record<string, PicklistLook>>>>;

/**
 * Found by slug ("LUSHA " is lusha), as `leadSourceKey` does in reports. `hasOwn`, because the keys come
 * from typed text and a bare lookup answers "constructor".
 */
export function lookOf(
  looks: PicklistLooks | undefined,
  list: PicklistName,
  value: string | null | undefined,
): PicklistLook | undefined {
  const key = (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return key && looks && Object.hasOwn(looks[list], key) ? looks[list][key] : undefined;
}

/** The list's default while it is still offered, else nothing. */
export function picklistDefault(looks: PicklistLooks | undefined, list: PicklistName, offered: readonly string[]): string {
  const value = looks ? Object.keys(looks[list]).find((v) => looks[list][v]?.isDefault) : undefined;
  return value && offered.includes(value) ? value : "";
}

/**
 * The admin's label, else the catalogue's, else a configured option tidied, else the text exactly as
 * typed, never re-cased. Null when nothing was recorded. `t` is the `leads` catalogue. Every page must
 * read a stored source through this, so one is never named two ways.
 */
export function leadSourceLabel(
  value: string | null,
  configured: readonly string[],
  t: { (key: string): string; has(key: string): boolean },
  looks?: PicklistLooks,
): string | null {
  const typed = value?.trim();
  if (!typed) return null;
  const own = lookOf(looks, "lead_source", typed)?.label;
  if (own) return own;
  if (t.has(`new.leadSourceOptions.${typed}`)) return t(`new.leadSourceOptions.${typed}`);
  return configured.includes(typed) ? humanizeOption(typed) : typed;
}

/**
 * Derived from the contact's numbers. `switchboard` is a company with only its HQ line and no person found
 * yet. `none` has no number or email.
 */
export type ContactChannel = "personal" | "switchboard" | "none";

export function contactChannel(c: {
  email: string | null;
  phone: string | null;
  hqPhone: string | null;
  directPhone: string | null;
}): ContactChannel {
  if (c.email || c.phone || c.directPhone) return "personal";
  return c.hqPhone ? "switchboard" : "none";
}
