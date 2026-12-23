/**
 * Client-safe. These are only what ships: the lists are rows in option_list_items (written by migration
 * 0142 from these words, so keep the two equal) that an instance edits, and the code reads the rows.
 */

/** In the order a menu shows them. */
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
 * One living document per company. A rule names it by key, so it may be renamed but never archived
 * (`modules/settings/option-lists.ts`).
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

/** For a decision recorded without a topic. */
export const FALLBACK_TOPIC = "other";
