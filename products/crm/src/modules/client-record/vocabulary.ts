/**
 * The words of the client record:
 * the shipped document kinds and decision topics, with their labels. Pure and
 * client-safe, so a card and a form can import it.
 *
 * The two lists are ordered option lists an instance edits beside their
 * pickers (Edit list…, or set_picklist_option): rows in option_list_items,
 * which migration 0142 wrote from these words, and the code reads the rows.
 * These are what ships: written to be right for most businesses as they
 * stand, so nobody has to edit them before the record works (founder:
 * configuration is an override, never a setup step). They stay here for
 * the kind guesser, the importer's offline plan and the test that holds the
 * migration's rows to them.
 */

/**
 * The document kinds a fresh instance offers, in the order a menu shows them.
 * Generic on purpose (renamed before they became permanent): a
 * findings summary or an audit is a report, an offer or an opportunity
 * write-up an internal note, and any page a web page.
 */
export const DOCUMENT_KINDS = [
  "profile",
  "call_summary",
  "internal_note",
  "report",
  "script",
  "deck",
  "proposal",
  "scope",
  "agreement",
  "brief",
  "brand_asset",
  "web_page",
  "other",
] as const;

/**
 * The company profile's kind: one living document per company, drawn first on
 * its page. A rule names it by key, so it is renamed and moved but never
 * archived (`modules/settings/option-lists.ts`).
 */
export const PROFILE_KIND = "profile";

export const DOCUMENT_KIND_LABELS: ReadonlyMap<string, string> = new Map([
  ["profile", "Profile"],
  ["call_summary", "Call summary"],
  ["internal_note", "Internal note"],
  ["report", "Report"],
  ["script", "Script"],
  ["deck", "Deck"],
  ["proposal", "Proposal"],
  ["scope", "Scope"],
  ["agreement", "Agreement"],
  ["brief", "Brief"],
  ["brand_asset", "Brand asset"],
  ["web_page", "Web page"],
  ["other", "Other"],
]);

/** The decision topics a fresh instance offers. */
export const DECISION_TOPICS = ["price", "payment_terms", "duration", "team", "scope", "terms", "messaging", "technical", "other"] as const;

export const DECISION_TOPIC_LABELS: ReadonlyMap<string, string> = new Map([
  ["price", "Price"],
  ["payment_terms", "Payment terms"],
  ["duration", "Duration"],
  ["team", "Team"],
  ["scope", "Scope"],
  ["terms", "Terms"],
  ["messaging", "Messaging"],
  ["technical", "Technical"],
  ["other", "Other"],
]);

/**
 * Topics whose decisions stand together rather than the latest replacing the
 * rest, as shipped: the topics migration 0142 gave the `cumulative` role. A
 * deal has one price at a time, but several scope items, several terms,
 * several things to say or never say (messaging) and several technical
 * choices all in force at once; and "other", where a decision nobody
 * classified lands, must never replace the last unclassified one.:
 * without this the supersede rule would have kept one "never say" line
 * per deal. An instance changes it per topic (the option's role, beside the
 * topic picker or with set_picklist_option); `supersedes` replaces on any
 * topic. The rule reads the rows, never this set.
 */
export const CUMULATIVE_TOPICS: ReadonlySet<string> = new Set(["scope", "terms", "messaging", "technical", "other"]);

/** The topic a decision recorded without one lands on. */
export const FALLBACK_TOPIC = "other";
