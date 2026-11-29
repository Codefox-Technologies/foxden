import type { Tone } from "@/common/tones";

/**
 * Client-safe option lists for Bastian's New Lead fields (#1). Kept free of any
 * server imports so both server code (service/validation) and client forms can
 * use them without dragging the DB graph into the client bundle. Text-backed so
 * the lists stay cheap to extend; display labels live in the i18n messages
 * (leads.new.leadSourceOptions / companySizeOptions).
 */
/**
 * What an instance that has never configured its dropdowns offers.
 *
 * Until the registry knobs landed these were the only lists there were, and
 * the lead sources were Codefox's own answers: its vendor stack (Lusha, Sales
 * Navigator, FullEnrich), so on any other client's instance the Lead source
 * dropdown offered six options of which four were the wrong company's tooling.
 * the fallback is the neutral list a fresh install's bootstrap
 * writes, and Codefox's six are its own data (migration 0149). The size bands
 * stay: Lusha's headcount mapping lands on them (`lusha/company-mapping.ts`),
 * and a fresh install gets plain headcount bands from bootstrap instead.
 *
 * The three form schemas that read these used to be `z.enum(LEAD_SOURCES)`,
 * which made the lists unconfigurable however the dropdown was rendered — an
 * instance offering "trade_show" would have shown it and then refused the
 * save. The schemas now check length only. A saved lead-source list is
 * enforced in the service on every path (`resolveLeadSource`); company size
 * is closed only by the New Lead form and the lead page's inline editor.
 *
 * The live lists are `leadSources` and `companySizes` in
 * `modules/settings/registry.ts`, editable on Settings and over MCP. These stay
 * as the fallback, so an instance that has never touched them behaves exactly
 * as it did before this file changed.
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
 * The English labels `messages/en.json` gives the shipped lead sources and size
 * bands (`leads.new.leadSourceOptions`, `leads.new.companySizeOptions`), for
 * code with no translator: the report engine, which MCP runs from `src` in an
 * image that carries no `messages/` directory (see `data-model/catalog.ts`).
 * constants.test.ts holds them equal to the catalogue. Maps, because the keys
 * come from typed text and an object would answer "constructor".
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
 * The default size bands, as a type.
 *
 * The shipped bands. Where a band starts is each band's own "From
 * (employees)" (PLAT-16; `picklist_options.min_headcount`), which
 * Lusha and LinkedIn capture map a headcount by (`companySizeBands`), so an
 * instance with its own bands gets one of its own.
 */
export type CompanySize = (typeof COMPANY_SIZES)[number];
export type LeadSource = (typeof LEAD_SOURCES)[number];

/**
 * The options for an edit-form `<select>`, with the stored value kept selectable
 * when it is not one of `values`.
 *
 * These two columns can hold text no dropdown offers: an import's "SME
 * (20–49)", a lead source written before the list was saved or since dropped
 * from it ("Sales Navigator"). A `<select>` whose `defaultValue`
 * matches no `<option>` renders the blank one, so a rep who opened the edit modal
 * to fix a phone number posted an empty Lead source and Company size and the save
 * cleared both columns, with no warning. The inline editor already keeps the
 * current value (`components/inline-edit.tsx`); this is the same rule for the
 * modals, which post every field on every save.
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

/**
 * A readable label for an option the message catalogue has never heard of.
 *
 * The six default lead sources and five size bands each have a hand-written
 * label in `messages/en.json`. An instance that configures its own options
 * ("trade_show", "partner_intro") has no such key, and next-intl renders a
 * missing key as the key path — so the dropdown would read
 * "leads.new.leadSourceOptions.trade_show". Falling back to the value itself,
 * tidied, is the difference between a configurable list and one that only
 * looks configurable.
 */
export function humanizeOption(value: string): string {
  const words = value.replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : value;
}

/** The two lists Settings → Picklists dresses, by the names the field catalogue gives them. */
export type PicklistName = "lead_source" | "company_size";

/**
 * What Settings → Picklists set on one value (Corwin): the label people
 * read, its colour, and whether a new lead starts on it. Only values with a
 * row are present, archived ones included, so an old record keeps its label;
 * a value with no row reads exactly as it did before picklists had rows.
 * Plain objects rather than Maps, so a page can hand them to a client form.
 */
export interface PicklistLook {
  label: string | null;
  tone: Tone | null;
  isDefault: boolean;
}
export type PicklistLooks = Readonly<Record<PicklistName, Readonly<Record<string, PicklistLook>>>>;

/**
 * One value's look, if it has one, found by its slug ("LUSHA " is lusha), the
 * rule `leadSourceKey` holds a report and a merge to, so a record shows the
 * label its group in a report has. `hasOwn`: the keys come from typed text,
 * and a bare lookup answers "constructor".
 */
export function lookOf(
  looks: PicklistLooks | undefined,
  list: PicklistName,
  value: string | null | undefined,
): PicklistLook | undefined {
  const key = (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return key && looks && Object.hasOwn(looks[list], key) ? looks[list][key] : undefined;
}

/** What a new record's dropdown starts on: the list's default while it is still offered, else nothing. */
export function picklistDefault(looks: PicklistLooks | undefined, list: PicklistName, offered: readonly string[]): string {
  const value = looks ? Object.keys(looks[list]).find((v) => looks[list][v]?.isDefault) : undefined;
  return value && offered.includes(value) ? value : "";
}

/**
 * What a stored lead source is called where it is shown rather than offered:
 * the label an admin gave it on Settings → Picklists, else the catalogue's
 * label ("sales_navigator" → Sales Navigator), else a configured option tidied
 * ("trade_show" → Trade show), else the text exactly as typed — an import's
 * "Lusha; mobile DNC-flagged" is never re-cased into words nobody wrote. Null
 * when nothing was recorded.
 *
 * `t` is the `leads` catalogue. The leads list and a deal's From-lead card both
 * read the value through here, so one source is never named two ways.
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
 * How a lead can be reached, derived from its contact's numbers (no column).
 * `switchboard` is a company the SDR agent verified with only its HQ line and a
 * decider's title for a name: a real lead, reached through reception until
 * Lusha or the call finds the person. `none` is an old row, or a capture with
 * no number or email yet.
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
