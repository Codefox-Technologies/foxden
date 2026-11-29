/**
 * The cards on a record page, and which of them the team sees (Corwin:
 * "Choose the order of the panels and fields on a record page, hide or group
 * them"). The record page's own Edit layout (Corwin) switches them on
 * and off, orders them within their column and groups the side column's into
 * named tabs: for the team, the `record_layout` setting that `set_setting`
 * writes too, and for a person their own (`users.record_layout`,
 * record-layout.ts). The order of the facts inside a card is not here.
 *
 * The header, the stage journey and the activity are the page itself and are
 * never listed. A card here still answers to its own gate: switched on, a card
 * whose module is off on the box (`module`) stays away. The card that holds
 * the record's Edit button (`locked`) cannot be switched off.
 *
 * Pure and client-safe, because the Layout view is a client component.
 */

export const RECORD_OBJECTS = ["lead", "contact", "company", "deal"] as const;
export type RecordObject = (typeof RECORD_OBJECTS)[number];

/** The wide column (the work) or the narrow one (the facts). */
export type RecordColumn = "work" | "facts";

type CardDef = {
  key: string;
  column: RecordColumn;
  name: string;
  line: string;
  locked?: true;
  module?: CardModule;
  /** Its name and line while a module is on: the deal's paper card is Agreements beside the documents module's Documents. */
  whenOn?: { module: CardModule; name: string; line: string };
};

/** A card's name and line on this instance: `whenOn`'s while its module is on, else its own. */
export function cardWords(card: { name: string; line: string; whenOn?: { module: CardModule; name: string; line: string } }, isOn: (module: CardModule) => boolean): { name: string; line: string } {
  return card.whenOn && isOn(card.whenOn.module) ? { name: card.whenOn.name, line: card.whenOn.line } : { name: card.name, line: card.line };
}

/** The optional modules a card can belong to (`config/env.ts` OPTIONAL_MODULES). */
export type CardModule = "partners" | "insights" | "documents";

/** Each record type's cards, in the order its page drew them before layouts. */
export const RECORD_CARDS = {
  lead: [
    { key: "commitments", column: "work", name: "Next steps", line: "Open tasks and what to do next." },
    { key: "meetings", column: "work", name: "Meetings", line: "Meetings booked, sat and missed." },
    { key: "about", column: "facts", name: "About", line: "The message, lead source and date received, with the Edit button.", locked: true },
    { key: "customFields", column: "facts", name: "Fields", line: "The fields no other card shows, built-in and your team's own, edited in place." },
    { key: "stageTimes", column: "facts", name: "Time in each stage", line: "How long it spent at each stage." },
    { key: "company", column: "facts", name: "Company", line: "Their company, size and vertical." },
    { key: "referralPartner", column: "facts", name: "Referral partner", line: "The partner who introduced them.", module: "partners" },
    { key: "notes", column: "facts", name: "Notes", line: "The person's notes, when there are any." },
    { key: "google", column: "facts", name: "Mail and calendar", line: "Mail and calendar from a connected Google or Microsoft 365 account." },
  ],
  contact: [
    { key: "commitments", column: "work", name: "Next steps", line: "Open tasks and what to do next." },
    { key: "opportunities", column: "work", name: "Opportunities", line: "Every opportunity they are on." },
    { key: "details", column: "facts", name: "Details", line: "Lead source and date added, with the Edit button.", locked: true },
    { key: "customFields", column: "facts", name: "Fields", line: "The fields no other card shows, built-in and your team's own, edited in place." },
    { key: "company", column: "facts", name: "Company", line: "Their company, size and vertical." },
    { key: "leads", column: "facts", name: "Leads", line: "Each lead they came in as, when there are any." },
    { key: "sites", column: "facts", name: "Sites", line: "Which of their company's sites they sit at." },
    { key: "referralPartner", column: "facts", name: "Referral partner", line: "The partner who introduced them.", module: "partners" },
    { key: "notes", column: "facts", name: "Notes", line: "The person's notes, when there are any." },
    { key: "google", column: "facts", name: "Mail and calendar", line: "Mail and calendar from a connected Google or Microsoft 365 account." },
  ],
  company: [
    { key: "profile", column: "work", name: "Profile", line: "What the client's business is, kept as one living document.", module: "documents" },
    { key: "commitments", column: "work", name: "Next steps", line: "Open tasks across its people and opportunities." },
    { key: "opportunities", column: "work", name: "Opportunities", line: "Its opportunities, open, won and lost." },
    { key: "people", column: "work", name: "People", line: "Its leads and contacts." },
    { key: "salesCycle", column: "work", name: "Sales cycle", line: "The milestones it has reached." },
    { key: "documents", column: "work", name: "Documents", line: "What was made for it, received from it and sent to it.", module: "documents" },
    { key: "decisions", column: "work", name: "Decisions", line: "What people decided for it: price, scope, what never to say.", module: "documents" },
    { key: "about", column: "facts", name: "About", line: "Vertical, size, region and key people, with the Edit button.", locked: true },
    { key: "customFields", column: "facts", name: "Fields", line: "The fields no other card shows, built-in and your team's own, edited in place." },
    { key: "referralPartner", column: "facts", name: "Referral partner", line: "The partner who introduced it.", module: "partners" },
    { key: "sites", column: "facts", name: "Sites", line: "Its branches, depots and offices." },
    { key: "brandKit", column: "facts", name: "Brand kit", line: "Logo and colours read from its website." },
  ],
  deal: [
    { key: "commitments", column: "work", name: "Next steps", line: "Open tasks and what to do next." },
    { key: "winBack", column: "work", name: "Win-back", line: "Why it was lost, on a lost opportunity." },
    { key: "milestones", column: "work", name: "Sales cycle", line: "The milestones it has reached." },
    { key: "paper", column: "work", name: "Documents", line: "The agreements sent for signature, and quote documents.", whenOn: { module: "documents", name: "Agreements", line: "The agreements sent for signature, and quote agreements." } },
    { key: "documents", column: "work", name: "Documents", line: "What was made for it, received and sent.", module: "documents" },
    { key: "decisions", column: "work", name: "Decisions", line: "What people decided for it, with the company's and every client's.", module: "documents" },
    // Phase 2's deal rooms: drawn only while Library is paired with this Fennec.
    { key: "room", column: "work", name: "Rooms", line: "Its rooms in Vulpes Library, who visited them, and a new room for it." },
    { key: "quotes", column: "work", name: "Quotes", line: "Quotes built from the catalogue." },
    { key: "details", column: "facts", name: "Details", line: "Pipeline, company, dates and region, with the Edit button.", locked: true },
    { key: "customFields", column: "facts", name: "Fields", line: "The fields no other card shows, built-in and your team's own, edited in place." },
    { key: "stageTimes", column: "facts", name: "Time in each stage", line: "How long it spent at each stage." },
    { key: "people", column: "facts", name: "People", line: "The main contact and everyone else on it." },
    { key: "partner", column: "facts", name: "Referral partner", line: "The partner, their share and payouts.", module: "partners" },
    { key: "forecast", column: "facts", name: "Forecast", line: "The predicted close and its readings.", module: "insights" },
    { key: "google", column: "facts", name: "Mail and calendar", line: "Mail and calendar from a connected Google or Microsoft 365 account." },
  ],
} as const satisfies Record<RecordObject, readonly CardDef[]>;

type Cards<O extends RecordObject> = (typeof RECORD_CARDS)[O][number];
/** The cards of one column of one record type's page. */
export type ColumnCardKey<O extends RecordObject, C extends RecordColumn> = Extract<Cards<O>, { column: C }>["key"];

/**
 * A record type's page as the team sees it: every card once in the order
 * drawn (each column takes its own from it), the cards switched off, and the
 * side column's cards that sit in a tab, by the tab's name.
 */
export type RecordLayout<O extends RecordObject = RecordObject> = { object: O; order: string[]; off: string[]; tabs: Record<string, string> };

/** The longest tab name, so the strip stays one line over a 340px column. */
export const TAB_NAME_MAX = 24;

/** A tab's name in the address: `?tab=sales`. */
export const tabSlug = (name: string) => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

const loose = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** `-deal.forecast` → the card it names, in its own spelling, or null when no record type has it. */
function cardOf(id: string): { object: RecordObject; card: CardDef } | null {
  const dot = id.indexOf(".");
  if (dot < 0) return null;
  const object = RECORD_OBJECTS.find((o) => loose(o) === loose(id.slice(0, dot)));
  const card = object && (RECORD_CARDS[object] as readonly CardDef[]).find((c) => loose(c.key) === loose(id.slice(dot + 1)));
  return object && card ? { object, card } : null;
}

/** One entry: a leading "-" switches the card off, and "@<name>" puts it in that tab. */
function entryOf(text: string) {
  const off = text.startsWith("-");
  const [id = "", ...tab] = (off ? text.slice(1) : text).split("@");
  return { off, id: id.trim(), tab: tab.join("@").trim().replace(/\s+/g, " ") };
}

/**
 * `record_layout` read or typed in: comma-separated entries, each in its own
 * spelling once a card is known, else as typed. Never refuses, so a card a
 * later release drops cannot take the setting, and every page, down with it;
 * `checkRecordLayout` refuses on the way in.
 */
export function parseRecordLayout(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw.map((v) => String(v)) : String(raw ?? "").split(",");
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const part of parts) {
    const { off, id, tab } = entryOf(part.trim());
    if (!id) continue;
    const known = cardOf(id);
    const name = known ? `${known.object}.${known.card.key}` : id;
    if (seen.has(name)) continue;
    seen.add(name);
    entries.push(`${off ? "-" : ""}${name}${tab ? `@${tab}` : ""}`);
  }
  return entries;
}

/** Throws with the reason for an entry that names no card, switches off one that stays, or puts a main-column card in a tab. */
export function checkRecordLayout(entries: readonly string[], refuse: (message: string) => never): void {
  for (const entry of entries) {
    const { off, id, tab } = entryOf(entry);
    const known = cardOf(id);
    if (!known) {
      refuse(`“${id}” is not a card on a record page. Cards: ${RECORD_OBJECTS.flatMap((o) => RECORD_CARDS[o].map((c) => `${o}.${c.key}`)).join(", ")}.`);
    }
    if (off && known.card.locked) refuse(`${known.card.name} holds the record's Edit button, so it stays on.`);
    if (tab && known.card.column !== "facts") refuse(`${known.card.name} is in the main column, and only the side column splits into tabs.`);
    if (tab.length > TAB_NAME_MAX) refuse(`“${tab}” is too long for a tab: ${TAB_NAME_MAX} characters at most.`);
    if (tab && !tabSlug(tab)) refuse(`“${tab}” needs a letter or a number to be a tab's name.`);
  }
}

const keysOf = (object: RecordObject): string[] => RECORD_CARDS[object].map((c) => c.key);

/** Each card once, in the order given, then any the list leaves out (one added later) in their own order. */
function completeOrder(object: RecordObject, order: readonly string[]): string[] {
  const keys = keysOf(object);
  return [...new Set([...order.filter((key) => keys.includes(key)), ...keys])];
}

/**
 * One record type's layout out of `record_layout`: a card no release has any
 * more left out, a card the list does not name last in its column, and a tab
 * on a main-column card (only a hand-edited row has one) ignored. Entries
 * that only switch cards off ("-deal.forecast") keep the page's own order;
 * once any card is named plainly or given a tab, the entries are the order.
 */
export function recordLayout<O extends RecordObject>(entries: readonly string[], object: O): RecordLayout<O> {
  const order: string[] = [];
  const off: string[] = [];
  const tabs: Record<string, string> = {};
  let ordered = false;
  for (const entry of entries) {
    const { off: isOff, id, tab } = entryOf(entry);
    const known = cardOf(id);
    if (known?.object !== object) continue;
    order.push(known.card.key);
    if (!isOff || tab) ordered = true;
    if (isOff && !known.card.locked) off.push(known.card.key);
    if (tab && tabSlug(tab) && known.card.column === "facts") tabs[known.card.key] = tab.slice(0, TAB_NAME_MAX);
  }
  return { object, order: completeOrder(object, ordered ? order : []), off, tabs };
}

/**
 * `record_layout` with one record type's layout replaced and every other
 * type's entries kept. Only the cards switched off while the order and tabs
 * are the page's own, so the setting stays short; every card in its place
 * once they are not.
 */
export function writeRecordLayout(entries: readonly string[], object: RecordObject, layout: Omit<RecordLayout, "object">, full = false): string[] {
  const others = entries.filter((entry) => cardOf(entryOf(entry).id)?.object !== object);
  const order = completeOrder(object, layout.order);
  // `full`: every card in its place, so a person's own layout stays theirs even when it is the page's own.
  const custom = full || order.join() !== keysOf(object).join() || order.some((key) => layout.tabs[key]?.trim());
  const own = order
    .filter((key) => custom || layout.off.includes(key))
    .map((key) => `${layout.off.includes(key) ? "-" : ""}${object}.${key}${layout.tabs[key]?.trim() ? `@${layout.tabs[key].trim()}` : ""}`);
  return [...others, ...own];
}

/** `entries` with every entry of `object` taken out: a person's own layout of it dropped. */
export function withoutRecordLayout(entries: readonly string[], object: RecordObject): string[] {
  return entries.filter((entry) => cardOf(entryOf(entry).id)?.object !== object);
}

/**
 * The page a person reads (Corwin: "saved for me or for the team"):
 * their own layout of `object` when they made one (`mine`, `users.record_layout`),
 * else the team's (`record_layout`). `own` says which, for "Back to the team's".
 */
export function layoutFor<O extends RecordObject>(team: readonly string[], mine: readonly string[] | null | undefined, object: O): RecordLayout<O> & { own: boolean } {
  const own = (mine ?? []).some((entry) => cardOf(entryOf(entry).id)?.object === object);
  return { ...recordLayout(own ? mine! : team, object), own };
}
