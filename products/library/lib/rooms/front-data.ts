/**
 * A room's front page as plain values: what `frontPage` decided for one
 * reader, turned into the words and flags components/rooms/front/Front.tsx draws. The visitor's page builds it for the
 * person reading; the owner's editor builds it for someone who has just arrived (`arrivingFront`), so the editor shows
 * exactly what a new visitor gets. Nothing here widens what is served: every value comes from the `ItemView`
 * lib/rooms/deliver.ts already decided.
 */
import type { DbOrTx } from "@/lib/db/client";
import { customHome } from "./custom";
import { itemView, liveItems, type ItemView } from "./deliver";
import { CHANGE_WORDS, frontPage, KIND_WORDS, REST_HEADING, type FrontKind, type FrontSection } from "./front-page";
import { gateView, type GateView } from "./gate/engine";
import { restatesOpening, shutItem, type ShutItem } from "./gate/visitor-words";
import { PREVIEW_VISITOR } from "./links";
import { readerFields, type ReaderFields } from "./reader";
import { sourceSpaceIds, type RoomRow } from "./rooms";

export type FrontItemKind = FrontKind;

/** One item of the list: what a visitor reads of it. */
export interface FrontItemData {
  id: string;
  title: string;
  slug: string;
  /** What it is called in the list ("Page", "PDF"); null when nothing of it is served. */
  kindWord: string | null;
  kind: FrontItemKind | null;
  /** Its summary, or its opening words where it may give them. */
  about: string | null;
  /** "New" or "Updated" since this reader was last here. */
  change: string | null;
  /** Nothing of it is served: its title and summary alone. */
  locked: boolean;
  /** When it opens, in its step's words ("Opens after you accept the terms"). */
  shutWords: string | null;
  /** The step that opens it is this reader's to take now: its link opens the step's sheet. */
  todo: boolean;
  /** Shut with no step to say when: "Opens later". */
  later: boolean;
  notReady: boolean;
}

export interface FrontSectionData {
  /** The heading drawn: the owner's, or "Also in this room" for the rest under a headed section; null for none. */
  heading: string | null;
  /** The owner's own heading, as stored; null for the items given none. */
  section: string | null;
  items: FrontItemData[];
}

/** A shut item that waits on someone, as its tag says it. */
const waitingTag = (s: Extract<ShutItem, { kind: "waiting" }>) => (s.current.step.kind === "owner-approval" ? `Waiting for ${s.on ?? "the room's owner"} to let you in` : `Waiting for ${s.on ?? "someone else"}`);

const shutOf = (gate: GateView | null, x: ItemView) => (gate && x.item.gated && (x.state === "locked" || (x.state === "open" && x.cut === "locked")) ? shutItem(gate, x.item) : null);

/** The list's sections as the page draws them, for the reader whose gate this is. */
export function frontData(sections: readonly FrontSection[], gate: GateView | null): FrontSectionData[] {
  const headed = sections.some((s) => s.heading);
  // What kind of thing an item is helps where the room mixes kinds: a room of pages alone does not say "Page" on every row.
  const mixed = sections.some((s) => s.entries.some((e) => e.kind && e.kind !== "page"));
  return sections.map((s, n) => ({
    // The items with no heading need one only where a headed section stands before them.
    heading: s.heading ?? (headed && n > 0 ? REST_HEADING : null),
    section: s.heading,
    items: s.entries.map((entry) => {
      const x = entry.view;
      const shut = shutOf(gate, x);
      // Shut, its status line says when it opens: a summary saying only that is not said twice.
      const about = entry.about && !((shut || x.state === "locked") && restatesOpening(entry.about)) ? entry.about : null;
      const shutWords = shut && shut.kind !== "nobody" ? (shut.kind === "waiting" ? waitingTag(shut) : shut.words) : null;
      return {
        id: x.item.id,
        title: x.item.title,
        slug: x.item.slug,
        kindWord: entry.kind && mixed ? KIND_WORDS[entry.kind] : null,
        kind: entry.kind,
        about,
        change: entry.change ? CHANGE_WORDS[entry.change] : null,
        locked: x.state === "locked",
        shutWords,
        todo: shut?.kind === "todo",
        later: !shutWords && x.state === "locked",
        notReady: x.state === "not-ready",
      };
    }),
  }));
}

export interface ArrivingFront {
  sections: FrontSectionData[];
  /** The custom front page, when the room has one: the item marked as its home. */
  home: { id: string; title: string; kind: "doc" | "artifact" | "file" | null; shut: boolean; /** What a newcomer is served of it: an interactive page open to them is the whole room (lib/rooms/custom.ts). */ served: { pageId: string; versionId: string } | null } | null;
  fields: ReaderFields;
  total: number;
}

/**
 * The front page as someone who has just arrived gets it, for the owner's editor: nobody's row, every step still to
 * take (so each locked item is shut), nothing recorded. The same reads a preview as a visitor makes
 * (`previewRoomLink`, `gateOptionsFor`), without a link: for people who may see the room.
 */
export async function arrivingFront(db: DbOrTx, room: RoomRow): Promise<ArrivingFront> {
  const reader = { id: `${PREVIEW_VISITOR}editor`, email: "" };
  const [items, sources] = await Promise.all([liveItems(db, room), sourceSpaceIds(db, room)]);
  const gate = items.some((i) => i.gated) ? await gateView(db, room, reader.id, { visitor: reader }) : null;
  const views = await Promise.all(items.map((item) => itemView(db, room, reader, item, sources, gate ?? undefined)));
  const fields = readerFields({ name: "", email: "", company: null }, room.preparedFor);
  const sections = frontData(frontPage(views, { fields }), gate);
  const home = views.find((v) => v.item.isHome) ?? null;
  const whole = customHome(home);
  return {
    sections,
    home: home ? { id: home.item.id, title: home.item.title, kind: home.state === "open" ? home.page.kind : null, shut: home.item.gated, served: whole ? { pageId: whole.page.id, versionId: whole.version.id } : null } : null,
    fields,
    total: sections.reduce((n, s) => n + s.items.length, 0),
  };
}
