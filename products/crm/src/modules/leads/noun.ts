/**
 * What this instance calls a lead, an opportunity and a partner.
 *
 * A business that works RFQs or enquiries should not be reading "Lead" in its
 * sidebar, on every form and on every timeline. The word is renamed at two
 * choke points rather than threaded through every `t()` call, because
 * next-intl has no global argument values and "{lead}" would have to be passed
 * by hand to sixty-odd messages in a dozen components:
 *
 * - the loaded message catalogue, once per request (`i18n/request.ts`), which
 *   reaches every server and client component and the partner portal;
 * - the handful of strings the code writes into timelines, tasks, pop-ups and
 *   mail, at WRITE time — the TEMPLATE is renamed before a name is spliced in,
 *   because a job title of "Ops Lead" is the person's, not ours to rename.
 *
 * It is product copy only. Routes, ids, the table, audit actions, MCP tool
 * names and anything already stored keep "lead", and so does the partnership
 * lead, which is the partners module's own record with its own word.
 *
 * With the default words both functions are the identity — the same string,
 * the same object — so an instance that never sets this reads exactly as before.
 */

/** `[singular, plural]`, plus `"a"`/`"an"` third when the first letter misleads. */
export type LeadNoun = readonly string[];

export const DEFAULT_LEAD_NOUN: LeadNoun = ["Lead", "Leads"];
// The same machinery for two more records (Corwin). Contact and company
// stay out: "contact" is also a verb and sits inside the stage "Contacted".
export const DEFAULT_OPPORTUNITY_NOUN: LeadNoun = ["Opportunity", "Opportunities"];
export const DEFAULT_PARTNER_NOUN: LeadNoun = ["Partner", "Partners"];

// Letters, marks, numbers, spaces and hyphens, and nothing else. The word is
// spliced into ICU templates BEFORE they are parsed: a `{`, `}`, `#` or `'`
// would break a message or change what a plural branch means.
const WORD = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} -]{0,29}$/u;

/** "Enquiry, Enquiries" / "RFQ, RFQs, an" / ["Enquiry", "Enquiries"]. Blank is the default. */
export function parseLeadNoun(raw: unknown, refuse: (message: string) => never): string[] {
  return parseNoun(raw, refuse, DEFAULT_LEAD_NOUN, "a lead");
}

/** `parseLeadNoun` for any record: `record` is how a refusal names it ("an opportunity"). */
export function parseNoun(
  raw: unknown,
  refuse: (message: string) => never,
  fallback: LeadNoun,
  record: string,
): string[] {
  const parts = (Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",")).map((p) =>
    p.trim(),
  );
  // Only TRAILING blanks go: an empty middle field is a missing plural, and
  // dropping it would read "Enquiry, , an" as a plural spelt "an".
  while (parts.length > 0 && !parts[parts.length - 1]) parts.pop();
  if (parts.length === 0) return [...fallback];
  const [singular = "", plural = "", article] = parts;
  if (parts.length > 3 || !singular || !plural) {
    refuse('Give the singular and the plural, comma-separated, e.g. "Enquiry, Enquiries", and "a" or "an" third if the word needs it.');
  }
  for (const word of [singular, plural]) {
    if (!WORD.test(word)) {
      refuse(`“${word}” cannot be what ${record} is called; use letters, numbers, spaces and hyphens, up to 30 characters.`);
    }
  }
  if (article === undefined) return [singular, plural];
  const a = article.toLowerCase();
  if (a !== "a" && a !== "an") refuse(`The third entry is the article, "a" or "an"; not “${article}”.`);
  return [singular, plural, a];
}

const isDefault = (noun: LeadNoun, fallback: LeadNoun) =>
  noun.length === 2 && noun[0] === fallback[0] && noun[1] === fallback[1];

const capitalise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

// "lead" or "leads" as a whole word, with the "a"/"an" in front of it when there
// is one, so the article can follow the new word. Never after "partnership " or
// "partner-": that is the other record. Never after "team ": a team lead is a
// person (the level Admin and People give), not the record. A catalogue ICU argument must not be a
// lead word ({leadCount}, not {leads}) — noun.test.ts holds every argument
// name fixed.
const LEAD_WORD = /(?<!(?:partner(?:ship)?|team)[ -])\b(?:(an?)(\s+))?(leads?)\b/gi;
// The catalogue calls the one record both "opportunity" and "deal" ("Deals
// going cold"), so a renamed opportunity takes both words; "deal_created" and
// the other rule triggers are identifiers and the \b keeps them.
const OPPORTUNITY_WORD = /\b(?:(an?)(\s+))?(opportunit(?:y|ies)|deals?)\b/gi;
// "partner" and "partners" only. "Partnership" names the relationship, so
// Partnership Leads keep their name; the partner portal takes the new word.
// "partner with us" is the verb.
const PARTNER_WORD = /\b(?:(an?)(\s+))?(partners?)\b(?!\s+with\b)/gi;

/**
 * The record word in one piece of product copy, in this instance's words.
 *
 * "Lead" takes the capitalised word and "lead" the lower-case one, except that
 * an acronym stays as typed ("RFQs", never "rFQs").
 *
 * ponytail: the automatic article is a first-letter guess ("an" before a vowel),
 * wrong for "an RFQ" or "a unit" — the optional third entry is the knob. English
 * only: a second locale needs its own word per locale.
 */
export function renameLead(text: string, noun: LeadNoun): string {
  return rename(text, noun, DEFAULT_LEAD_NOUN, LEAD_WORD);
}

export function renameOpportunity(text: string, noun: LeadNoun): string {
  return rename(text, noun, DEFAULT_OPPORTUNITY_NOUN, OPPORTUNITY_WORD);
}

export function renamePartner(text: string, noun: LeadNoun): string {
  return rename(text, noun, DEFAULT_PARTNER_NOUN, PARTNER_WORD);
}

/** The three words an instance may rename, as `getSettings` reads them. */
export interface RecordNouns {
  leadNoun: LeadNoun;
  opportunityNoun?: LeadNoun;
  partnerNoun?: LeadNoun;
}

/**
 * Every renamed record word in one piece of copy. The lead goes first: its
 * regex steps round "partnership lead" by the partner word, which must still
 * be there.
 */
export function renameRecords(text: string, nouns: RecordNouns): string {
  return renamePartner(
    renameOpportunity(renameLead(text, nouns.leadNoun), nouns.opportunityNoun ?? DEFAULT_OPPORTUNITY_NOUN),
    nouns.partnerNoun ?? DEFAULT_PARTNER_NOUN,
  );
}

function rename(text: string, noun: LeadNoun, fallback: LeadNoun, pattern: RegExp): string {
  if (isDefault(noun, fallback)) return text;
  const [singular = "", plural = "", article] = noun;
  return text.replace(pattern, (_match, a: string | undefined, gap: string | undefined, found: string) => {
    const word = /s$/i.test(found) ? plural : singular;
    const shaped =
      found.charAt(0) !== found.charAt(0).toLowerCase()
        ? capitalise(word)
        : /^\p{Lu}{2}/u.test(word)
          ? word
          : word.charAt(0).toLowerCase() + word.slice(1);
    if (!a) return shaped;
    const chosen = article ?? (/^[aeiou]/i.test(shaped) ? "an" : "a");
    return `${a.charAt(0) === "A" ? capitalise(chosen) : chosen}${gap}${shaped}`;
  });
}

type Messages = { [key: string]: string | Messages };

/**
 * A whole message catalogue in this instance's words: every string leaf through
 * `renameRecords`, every key as it was. The default words return the SAME object.
 * A bare noun is the lead's, as before.
 *
 * ponytail: a renamed instance pays one regex pass over ~2,000 strings per
 * request (a few ms); memoise by `noun.join()` if it ever shows in a profile.
 */
export function renameMessages<T extends Messages>(messages: T, nouns: LeadNoun | RecordNouns): T {
  const all: RecordNouns = Array.isArray(nouns) ? { leadNoun: nouns } : (nouns as RecordNouns);
  if (
    isDefault(all.leadNoun, DEFAULT_LEAD_NOUN) &&
    isDefault(all.opportunityNoun ?? DEFAULT_OPPORTUNITY_NOUN, DEFAULT_OPPORTUNITY_NOUN) &&
    isDefault(all.partnerNoun ?? DEFAULT_PARTNER_NOUN, DEFAULT_PARTNER_NOUN)
  ) {
    return messages;
  }
  const walk = (node: string | Messages): string | Messages =>
    typeof node === "string"
      ? renameRecords(node, all)
      : Object.fromEntries(Object.entries(node).map(([key, value]) => [key, walk(value)]));
  return walk(messages) as T;
}
