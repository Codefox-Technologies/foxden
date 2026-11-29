/**
 * The elements of a room, for a page that is the room (the owner's ruling: "a custom room is literally
 * custom", a page its author builds with "elements of the room in it").
 * A custom room's page is an interactive page in its sandboxed frame, and its
 * author places the room's working parts in their own design with attributes:
 *
 * - `data-room-item="<an item's address or its title>"` on anything: pressed, the room opens that item;
 * - `data-room-items` on a container: the runtime fills it with the room's list (`data-room-section="<heading>"`
 *   narrows it to one of the owner's sections);
 * - `data-room-ask` on a container: the question box;
 * - `data-room-name` on any element: the room's name, as text;
 * - `data-room-sender` on a container: who sent the room (their name and organisation), as text;
 * - `data-room-note` on a container: the welcome message, filled for this reader, as text;
 * - `data-room-uses="items ask"` on any element: a scripted page that draws these itself (from `window.room`) says so.
 *
 * This module is the pure half both sides read: what the frame is told about the room (`RoomElements`, built from
 * the front page the server already decided for this reader, so it carries nothing the standard list would not
 * show them), which item a reference from the frame names (`resolveItem`: the page that drew the frame decides, from
 * the server's own list, and a frame never supplies an address), and which elements a stored page places
 * (`ElementsUsed`, read from its source by lib/rooms/custom.ts; `uncovered`), so a page that leaves an item
 * unreachable, or has no question box, gets the room's own quiet fallback and nobody is stranded.
 *
 * Imports nothing but types: the visitor's page and the frame's runtime both read it.
 */
import type { FrontSectionData } from "./front-data";

/** One item as the frame is told of it: what the standard list shows this reader, and nothing more. */
export interface RoomElementItem {
  /** Its address in the room (its slug): what `data-room-item` names, and what the frame sends back. */
  key: string;
  title: string;
  /** "pdf", "page", "interactive"...; null where nothing of it is served. */
  kind: string | null;
  /** The word for its kind ("PDF"), where the room's list says one. */
  kindWord: string | null;
  about: string | null;
  /** "New" or "Updated" since this reader was last here. */
  change: string | null;
  /** Shut for this reader now. */
  shut: boolean;
  /** When it opens, in its step's words; "Opens later" where no step says. */
  opens: string | null;
  /** The owner's section heading it is listed under; null for none. */
  section: string | null;
}

/** Who sent the room, as the sender's card says it: a name and their organisation, nothing else of them. */
export interface RoomElementSender {
  name: string;
  organisation: string;
}

export interface RoomElements {
  name: string;
  /** The room's sender (its owner), where it has one. */
  sender: RoomElementSender | null;
  /** The welcome message, already filled for this reader (lib/rooms/reader.ts `fillNote`); null where none is written. */
  note: string | null;
  items: RoomElementItem[];
  ask: {
    /** False where nothing is sent from here (a preview, the owner's editor): the box is drawn switched off. */
    on: boolean;
    /** The sender's first name, for the box's own words. */
    to: string | null;
    /** What a switched-off box says of itself. */
    note: string | null;
  };
}

/** The frame's items, from the front page as it was decided for this reader. */
export function elementItems(sections: readonly FrontSectionData[]): RoomElementItem[] {
  return sections.flatMap((s) =>
    s.items.map((i) => ({
      key: i.slug,
      title: i.title,
      kind: i.kind,
      kindWord: i.kindWord,
      about: i.about,
      change: i.change,
      shut: i.locked || !!i.shutWords || i.later,
      opens: i.shutWords ?? (i.later ? "Opens later" : i.notReady ? "Not ready yet" : null),
      section: s.section,
    })),
  );
}

/** How a reference is compared: letters and figures, in lower case, whatever stands between them. */
export const refKey = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

/**
 * The item a reference names, among the items the server listed for this reader: by its address, else by its title.
 * A title two items share names neither. Anything else (another room's item, an address, a path, a URL) names nothing.
 */
export function resolveItem<T extends { key: string; title: string }>(items: readonly T[], ref: string): T | null {
  const exact = items.find((i) => i.key === ref.trim());
  if (exact) return exact;
  const wanted = refKey(ref);
  if (!wanted) return null;
  const byKey = items.filter((i) => refKey(i.key) === wanted);
  if (byKey.length === 1) return byKey[0]!;
  const byTitle = items.filter((i) => refKey(i.title) === wanted);
  return byTitle.length === 1 ? byTitle[0]! : null;
}

/**
 * A question a frame handed over, as it is shown to the reader and then sent: the same words both times. What could
 * make the words shown differ from the words read is taken out first: characters that draw nothing or turn the
 * text's direction round, and runs of blank lines that would push the rest out of sight.
 */
export function questionWords(body: string): string {
  return body
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/ ?\r?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A yes this soon after the question's dialog opened was a press meant for something else (a second click the page asked for): it is not taken. */
export const CONFIRM_MIN_MS = 700;

/** What a stored page places of the room. */
export interface ElementsUsed {
  /** A list of everything (`data-room-items` with no section), or the page says it draws the items itself. */
  list: boolean;
  /** The sections its narrowed lists name. */
  sections: string[];
  /** What its `data-room-item` links name. */
  links: string[];
  ask: boolean;
  /** The room's name, the sender's card and the welcome message, each where the page places it. */
  name: boolean;
  sender: boolean;
  note: boolean;
}

export const NO_ELEMENTS: ElementsUsed = { list: false, sections: [], links: [], ask: false, name: false, sender: false, note: false };

/** What a page's `data-room-item` links name that this room does not hold: pressed, such a link opens the room's own list instead of nothing. */
export function unmatched<T extends { key: string; title: string }>(items: readonly T[], used: ElementsUsed): string[] {
  const seen = new Set<string>();
  return used.links.filter((ref) => !resolveItem(items, ref) && !seen.has(refKey(ref)) && !!seen.add(refKey(ref)));
}

/** The items a page gives its reader no way to: listed by none of its lists and named by none of its links. */
export function uncovered<T extends { key: string; title: string; section: string | null }>(items: readonly T[], used: ElementsUsed): T[] {
  if (used.list) return [];
  const sections = new Set(used.sections.map(refKey));
  const linked = new Set(used.links.map((ref) => resolveItem(items, ref)?.key).filter(Boolean));
  return items.filter((i) => !linked.has(i.key) && !(i.section && sections.has(refKey(i.section))));
}

/** The elements in a sentence each, for whoever writes a custom room's page: an agent's tool, the AI's brief, the editor's help. */
export const ROOM_ELEMENTS_WORDS =
  "A custom room's page is the whole room: nothing is drawn round it but one thin credit strip, so the page places the room's working parts itself, with attributes. " +
  'data-room-item="<an item\'s title>" on any element (a card, a button, a link) makes it open that item of the room. ' +
  "data-room-items on an empty container is filled with the room's list of items (each an <a class=\"room-item\"> with .room-item-title, .room-item-about, .room-item-badge, .room-item-meta), which the page may style; add data-room-section=\"<a section heading>\" for one section's items. " +
  "data-room-ask on an empty container is the question box (a .room-ask-input textarea and a .room-ask-send button), whose questions reach the room's owner. " +
  "data-room-name on any element is filled with the room's name; data-room-sender on an empty container with who sent it (.room-sender-name, .room-sender-org); data-room-note on an empty container with the welcome message for this reader (a .room-note-line paragraph each), and is hidden where the room has none. " +
  "A page that leaves an item unreachable, or has no question box, still works: the room adds one small button of its own for what is missing.";

/** A page that uses every element, short enough to read at a glance: the editor offers it to copy. */
export const ROOM_ELEMENTS_EXAMPLE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>
  body { margin: 0; font: 17px/1.5 system-ui, sans-serif; color: #1c1c1c; }
  header { padding: 72px 24px; background: #b3261e; color: #fff; }
  main { max-width: 760px; margin: 0 auto; padding: 40px 24px; display: grid; gap: 40px; }
  .start { padding: 14px 22px; border-radius: 999px; background: #fff; color: #b3261e; font-weight: 700; }
  .room-item { border-color: #b3261e33; } .room-item-title { color: #b3261e; }
</style></head>
<body>
  <header data-section="welcome">
    <p data-room-name></p>
    <h1>Welcome <span data-reader-field="first_name"></span></h1>
    <button class="start" data-room-item="The proposal">Read the proposal</button>
  </header>
  <main>
    <section data-section="note"><div data-room-note></div><div data-room-sender></div></section>
    <section data-section="documents"><h2>Everything in this room</h2><div data-room-items></div></section>
    <section data-section="questions"><h2>Ask us anything</h2><div data-room-ask></div></section>
  </main>
</body>
</html>`;
